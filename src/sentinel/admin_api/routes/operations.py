"""Inventario WITSML, borrado administrativo y salud operativa."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from sentinel.admin_api.deps import (
    AuthContext,
    audit,
    correlation_id,
    get_services,
    require_csrf,
    require_permission,
    require_recent_auth,
)
from sentinel.admin_api.schemas import (
    CurveView,
    DependencyHealthView,
    HealthView,
    MessageView,
    ObjectCreateRequest,
    ObjectDeleteRequest,
    ObjectOverviewView,
    ObjectOwnerRequest,
    ObjectOwnerView,
    ObjectRefView,
    ObjectView,
)
from sentinel.bootstrap.container import RequestServices
from sentinel.identity_access.domain import AdminPermission
from sentinel.shared.errors import ConflictError, ValidationError
from sentinel.witsml_application.domain.codes import WmlsCode
from sentinel.witsml_application.domain.errors import WitsmlError
from sentinel.witsml_application.inventory import ObjectSummary

# Tipos que el panel administra; ``objectType=all`` busca en todos ellos.
PANEL_OBJECT_TYPES = ("well", "wellbore", "log", "mudLog", "trajectory")
UNASSIGNED_OWNER = "none"

router = APIRouter(tags=["Operación"])


def _bind_objects(services: RequestServices, auth: AuthContext) -> None:
    """Lectura y borrado de objetos acotados a la cuenta dueña de la identidad.

    El lector vinculado solo ve lo de su cuenta de servicio. El superadministrador y
    los demás administradores no tienen cuenta dueña y ven todos los objetos.
    """
    services.repos.bind_owner(auth.principal.owner_id)


def _object_view(item: ObjectSummary) -> ObjectView:
    return ObjectView(
        object_type=item.object_type,
        uid=item.uid,
        uid_well=item.uid_well,
        uid_wellbore=item.uid_wellbore,
        name=item.name,
        created_at=item.created_at,
        changed_at=item.changed_at,
        growing=item.growing,
        owner_id=item.owner_id,
    )


@router.get("/objects", response_model=list[ObjectView])
async def search_objects(
    auth: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_READ)),
    services: RequestServices = Depends(get_services),
    object_type: str = Query(alias="objectType"),
    uid_well: str | None = None,
    uid_wellbore: str | None = None,
    name: str | None = None,
    uid: str | None = Query(default=None, max_length=64),
    q: str | None = Query(default=None, max_length=64),
    owner: str | None = Query(default=None, max_length=64),
    growing: bool | None = None,
    sort: str = Query(default="id", pattern="^(id|recent)$"),
    limit: int = Query(default=200, ge=1, le=1000),
) -> list[ObjectView]:
    """Inventario con filtros.

    ``objectType=all`` busca en los cinco tipos del panel. ``q`` busca texto parcial en
    uid o nombre. ``owner`` filtra por cuenta dueña (``none`` = sin asignar); un lector
    vinculado solo ve su propia cuenta, así que el filtro no amplía nada.
    """
    _bind_objects(services, auth)
    types = PANEL_OBJECT_TYPES if object_type == "all" else (object_type,)
    newest_first = sort == "recent" or object_type == "all"
    items: list[ObjectSummary] = []
    for each_type in types:
        items += await services.inventory.search(
            each_type,
            uid_well=uid_well,
            uid_wellbore=uid_wellbore,
            name=name,
            uid=uid,
            contains=q,
            owner_id=owner if owner and owner != UNASSIGNED_OWNER else None,
            owner_unassigned=owner == UNASSIGNED_OWNER,
            growing=growing,
            newest_first=newest_first,
            allowed_wells=auth.principal.readable_wells,
            limit=limit,
            principal=auth.principal,
        )
    if len(types) > 1:
        items.sort(key=lambda item: item.changed_at, reverse=True)
        items = items[:limit]
    return [_object_view(item) for item in items]


@router.get("/objects/owners", response_model=list[ObjectOwnerView])
async def list_object_owners(
    auth: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_READ)),
    services: RequestServices = Depends(get_services),
) -> list[ObjectOwnerView]:
    """Cuentas que pueden ser dueñas de objetos, para filtrar el inventario.

    Solo nombre e id: quien ve objetos no necesita gestionar cuentas para saber de quién son.
    Un lector vinculado solo recibe su propia cuenta.
    """
    accounts = await services.identities.list_service_accounts(include_archived=True)
    own = auth.principal.owner_id
    return [
        ObjectOwnerView(id=account.id, name=account.name, enabled=account.enabled)
        for account in sorted(accounts, key=lambda item: item.name.lower())
        if own is None or account.id == own
    ]


async def _create_object(
    services: RequestServices,
    auth: AuthContext,
    request: Request,
    *,
    object_type: str,
    payload: ObjectCreateRequest,
) -> ObjectView:
    # Valida que la cuenta exista; luego el alta y las lecturas quedan acotadas a ella.
    await services.identities.get_service_account(payload.owner_id)
    services.repos.bind_owner(payload.owner_id)
    try:
        uid = await services.witsml.create_object_as_admin(
            object_type,
            uid=payload.uid,
            uid_well=payload.uid_well,
            name=payload.name,
            details=payload.details,
        )
    except WitsmlError as exc:
        if exc.wmls_code == int(WmlsCode.DUPLICATE_OBJECT):
            raise ConflictError("Ya existe un objeto con ese uid.") from exc
        raise ValidationError(str(exc)) from exc
    await audit(
        services,
        auth,
        action="object.created",
        correlation=correlation_id(request),
        object_type=object_type,
        object_uid=uid,
        details={
            "uid_well": payload.uid_well,
            "name": payload.name,
            "owner_id": payload.owner_id,
            "fields": sorted(payload.details),
        },
    )
    item = await services.inventory.get(
        object_type, uid, uid_well=payload.uid_well, uid_wellbore=None
    )
    return _object_view(item)


@router.post("/objects/{object_type}/owner", response_model=ObjectView)
async def assign_object_owner(
    object_type: str,
    payload: ObjectOwnerRequest,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ObjectView:
    """Asigna un objeto y sus descendientes a otra cuenta de servicio."""
    await services.identities.get_service_account(payload.owner_id)
    moved = await services.inventory.assign_owner(
        object_type,
        payload.uid,
        uid_well=payload.uid_well,
        uid_wellbore=payload.uid_wellbore,
        owner_id=payload.owner_id,
    )
    await audit(
        services,
        auth,
        action="object.owner_changed",
        correlation=correlation_id(request),
        object_type=object_type,
        object_uid=payload.uid,
        details={"owner_id": payload.owner_id, "moved": moved},
    )
    item = await services.inventory.get(
        object_type, payload.uid, uid_well=payload.uid_well, uid_wellbore=payload.uid_wellbore
    )
    return _object_view(item)


@router.post("/objects/well", response_model=ObjectView, status_code=201)
async def create_well(
    payload: ObjectCreateRequest,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ObjectView:
    if payload.uid_well:
        raise ValidationError("Un pozo no admite uid_well; use el alta de pozo lateral.")
    return await _create_object(
        services, auth, request, object_type="well", payload=payload
    )


@router.post("/objects/wellbore", response_model=ObjectView, status_code=201)
async def create_wellbore(
    payload: ObjectCreateRequest,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ObjectView:
    if not payload.uid_well:
        raise ValidationError("Indique el uid del pozo al que pertenece el pozo lateral.")
    return await _create_object(
        services, auth, request, object_type="wellbore", payload=payload
    )


@router.get("/objects/{object_type}/{uid}", response_model=ObjectView)
async def get_object(
    object_type: str,
    uid: str,
    auth: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_READ)),
    services: RequestServices = Depends(get_services),
    uid_well: str | None = None,
    uid_wellbore: str | None = None,
) -> ObjectView:
    _bind_objects(services, auth)
    item = await services.inventory.get(
        object_type,
        uid,
        uid_well=uid_well,
        uid_wellbore=uid_wellbore,
        principal=auth.principal,
    )
    return _object_view(item)


@router.get("/objects/{object_type}/{uid}/overview", response_model=ObjectOverviewView)
async def get_object_overview(
    object_type: str,
    uid: str,
    auth: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_READ)),
    services: RequestServices = Depends(get_services),
    uid_well: str | None = None,
    uid_wellbore: str | None = None,
) -> ObjectOverviewView:
    """Detalle completo: padres con nombre, dependientes, datos técnicos y curvas."""
    _bind_objects(services, auth)
    overview = await services.inventory.overview(
        object_type,
        uid,
        uid_well=uid_well,
        uid_wellbore=uid_wellbore,
        principal=auth.principal,
    )
    return ObjectOverviewView(
        object=_object_view(overview.summary),
        well=ObjectRefView(uid=overview.well.uid, name=overview.well.name)
        if overview.well
        else None,
        wellbore=ObjectRefView(uid=overview.wellbore.uid, name=overview.wellbore.name)
        if overview.wellbore
        else None,
        children=[_object_view(child) for child in overview.children],
        children_truncated=overview.children_truncated,
        facts=overview.facts,
        curves=[
            CurveView(
                mnemonic=curve.mnemonic,
                unit=curve.unit,
                is_index=curve.is_index,
                description=curve.description,
            )
            for curve in overview.curves
        ],
    )


@router.get("/objects/{object_type}/{uid}/dependencies", response_model=list[str])
async def get_object_dependencies(
    object_type: str,
    uid: str,
    auth: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_READ)),
    services: RequestServices = Depends(get_services),
    uid_well: str | None = None,
    uid_wellbore: str | None = None,
) -> list[str]:
    _bind_objects(services, auth)
    return await services.inventory.dependencies(
        object_type,
        uid,
        uid_well=uid_well,
        uid_wellbore=uid_wellbore,
        principal=auth.principal,
    )


@router.post("/objects/{object_type}/{uid}/delete", response_model=MessageView)
async def delete_object(
    object_type: str,
    uid: str,
    payload: ObjectDeleteRequest,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_DELETE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
    uid_well: str | None = None,
    uid_wellbore: str | None = None,
) -> MessageView:
    if payload.confirmation.strip() != uid:
        raise ValidationError(
            "La confirmación debe coincidir exactamente con el uid del objeto."
        )
    _bind_objects(services, auth)
    await services.inventory.delete(
        object_type,
        uid,
        uid_well=uid_well,
        uid_wellbore=uid_wellbore,
        actor=auth.principal.name,
    )
    await audit(
        services,
        auth,
        action="object.deleted",
        correlation=correlation_id(request),
        object_type=object_type,
        object_uid=uid,
        details={"reason": payload.reason},
    )
    return MessageView(message="Objeto eliminado y registrado en ChangeLog.")


# ----------------------------------------------------------------------
# Salud
# ----------------------------------------------------------------------
@router.get("/health", response_model=HealthView)
async def health(services: RequestServices = Depends(get_services)) -> HealthView:
    return HealthView(status=await services.health.overall())


@router.get("/health/ready", response_model=HealthView)
async def health_ready(
    _: AuthContext = Depends(require_permission(AdminPermission.HEALTH_READ)),
    services: RequestServices = Depends(get_services),
) -> HealthView:
    return HealthView(status="ready" if await services.health.ready() else "not_ready")


@router.get("/health/dependencies", response_model=DependencyHealthView)
async def health_dependencies(
    _: AuthContext = Depends(require_permission(AdminPermission.HEALTH_READ)),
    services: RequestServices = Depends(get_services),
) -> DependencyHealthView:
    dependencies = await services.health.dependencies()
    return DependencyHealthView(
        status=await services.health.overall(), dependencies=dependencies
    )
