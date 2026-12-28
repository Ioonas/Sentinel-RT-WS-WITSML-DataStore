"""Inventario WITSML, borrado administrativo y salud operativa."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request

from sentinel.admin_api.deps import (
    AuthContext,
    audit,
    correlation_id,
    get_services,
    require_any_permission,
    require_csrf,
    require_permission,
    require_recent_auth,
)
from sentinel.admin_api.linked_notice import notify_linked_readers
from sentinel.admin_api.schemas import (
    CurveView,
    DependencyHealthView,
    HealthView,
    MessageView,
    ObjectCreateRequest,
    ObjectDeleteRequest,
    ObjectEditRequest,
    ObjectOverviewView,
    ObjectOwnerRequest,
    ObjectOwnerView,
    ObjectRefView,
    ObjectScopedCreateRequest,
    ObjectView,
)
from sentinel.bootstrap.container import RequestServices
from sentinel.identity_access.domain import AdminPermission
from sentinel.shared.errors import ConflictError, NotFoundError, ValidationError
from sentinel.witsml_application.domain.codes import WmlsCode
from sentinel.witsml_application.domain.errors import WitsmlError
from sentinel.witsml_application.inventory import SENSITIVE_FIELDS, ObjectSummary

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


# Valor de ``owner`` para objetos sin cuenta dueña.
OWNER_UNASSIGNED = "none"
OwnerQuery = Query(default=None, min_length=1, max_length=64)


async def _bind_target(
    services: RequestServices,
    auth: AuthContext,
    object_type: str,
    uid: str,
    uid_well: str | None,
    uid_wellbore: str | None,
    owner: str | None,
) -> None:
    """Liga la sesión a la cuenta dueña del objeto que se consulta o se borra.

    Cada cuenta tiene su propio espacio de uids, así que el panel (que ve todas) debe
    decir de qué cuenta es el objeto: ``owner`` es el id de la cuenta o ``none`` si no
    tiene dueña. Sin ``owner``, si varias cuentas tienen ese uid, responde 409 en vez de
    elegir uno al azar. Un lector vinculado solo ve su cuenta y ``owner`` se ignora.
    """
    if auth.principal.owner_id is not None:
        services.repos.bind_owner(auth.principal.owner_id)
        return
    if owner == OWNER_UNASSIGNED:
        services.repos.bind_unassigned_owner()
        return
    if owner:
        services.repos.bind_owner(owner)
        return
    services.repos.bind_owner(None)
    matches = await services.inventory.search(
        object_type,
        uid=uid,
        uid_well=None if object_type == "well" else uid_well,
        uid_wellbore=uid_wellbore if object_type not in ("well", "wellbore") else None,
        limit=2,
    )
    if len(matches) > 1:
        raise ConflictError(
            "Varias cuentas de servicio tienen un objeto con ese uid; indique la cuenta dueña."
        )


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
    if object_type == "wellbore" and payload.uid_well:
        # El pozo lateral solo puede colgar de un pozo de la misma cuenta dueña.
        try:
            await services.inventory.get("well", payload.uid_well)
        except NotFoundError as exc:
            raise ValidationError("El pozo indicado no pertenece a la cuenta dueña.") from exc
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
    if object_type == "well":
        # Igual que WMLS y el alta de la cuenta vinculada: el pozo entra al alcance de su dueña.
        await services.identities.add_well_to_scope(payload.owner_id, uid)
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
    tipo = "pozo" if object_type == "well" else "pozo lateral"
    await notify_linked_readers(
        services,
        payload.owner_id,
        change=f"alta de {tipo} «{payload.name}» ({uid})",
        actor=auth.principal.name,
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
    current = payload.current_owner
    moved = await services.inventory.assign_owner(
        object_type,
        payload.uid,
        uid_well=payload.uid_well,
        uid_wellbore=payload.uid_wellbore,
        owner_id=payload.owner_id,
        current_owner=None if current == OWNER_UNASSIGNED else current,
        match_current_owner=current is not None,
    )
    await audit(
        services,
        auth,
        action="object.owner_changed",
        correlation=correlation_id(request),
        object_type=object_type,
        object_uid=payload.uid,
        details={
            "owner_id": payload.owner_id,
            "previous_owner_id": payload.current_owner,
            "moved": moved,
        },
    )
    # Quien pierde el objeto y quien lo recibe deben enterarse.
    if current not in (None, OWNER_UNASSIGNED):
        await notify_linked_readers(
            services,
            current,
            change=f"salida del objeto {payload.uid} de la cuenta",
            actor=auth.principal.name,
        )
    await notify_linked_readers(
        services,
        payload.owner_id,
        change=f"entrada del objeto {payload.uid} a la cuenta",
        actor=auth.principal.name,
    )
    services.repos.bind_owner(payload.owner_id)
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
    return await _create_object(services, auth, request, object_type="well", payload=payload)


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
    return await _create_object(services, auth, request, object_type="wellbore", payload=payload)


@router.get("/objects/{object_type}/{uid}", response_model=ObjectView)
async def get_object(
    object_type: str,
    uid: str,
    auth: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_READ)),
    services: RequestServices = Depends(get_services),
    uid_well: str | None = None,
    uid_wellbore: str | None = None,
    owner: str | None = OwnerQuery,
) -> ObjectView:
    await _bind_target(services, auth, object_type, uid, uid_well, uid_wellbore, owner)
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
    owner: str | None = OwnerQuery,
) -> ObjectOverviewView:
    """Detalle completo: padres con nombre, dependientes, datos técnicos y curvas."""
    await _bind_target(services, auth, object_type, uid, uid_well, uid_wellbore, owner)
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
        editable=overview.editable,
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
    owner: str | None = OwnerQuery,
) -> list[str]:
    await _bind_target(services, auth, object_type, uid, uid_well, uid_wellbore, owner)
    return await services.inventory.dependencies(
        object_type,
        uid,
        uid_well=uid_well,
        uid_wellbore=uid_wellbore,
        principal=auth.principal,
    )


@router.post("/objects/{object_type}/scoped", response_model=ObjectView, status_code=201)
async def create_scoped_object(
    object_type: str,
    payload: ObjectScopedCreateRequest,
    request: Request,
    auth: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_CREATE_SCOPED)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ObjectView:
    """Alta por la cuenta vinculada: el objeto queda a nombre de su cuenta de servicio."""
    if object_type not in ("well", "wellbore"):
        raise ValidationError("El alta desde el panel solo aplica a pozos y pozos laterales.")
    account_id = auth.principal.owner_id
    if not account_id:
        raise ConflictError("La persona no está vinculada a una cuenta de servicio.")
    readable = auth.principal.readable_wells
    if object_type == "wellbore":
        # El pozo lateral solo puede colgar de un pozo que ya está en el alcance.
        if (
            payload.uid_well is None
            or readable is None
            or payload.uid_well.lower() not in {well.lower() for well in readable}
        ):
            raise NotFoundError("Pozo no encontrado.")
    elif payload.uid_well:
        raise ValidationError("Un pozo no admite uid_well; use el alta de pozo lateral.")
    services.repos.bind_owner(account_id)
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
    if object_type == "well":
        # Igual que WMLS: el pozo que crea la cuenta entra en su alcance.
        await services.identities.add_well_to_scope(account_id, uid)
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
            "owner_id": account_id,
            "reason": payload.reason,
            "fields": sorted(payload.details),
        },
    )
    tipo = "pozo" if object_type == "well" else "pozo lateral"
    await notify_linked_readers(
        services,
        account_id,
        change=f"alta de {tipo} «{payload.name}» ({uid})",
        actor=auth.principal.name,
        reason=payload.reason,
    )
    item = await services.inventory.get(
        object_type,
        uid,
        uid_well=payload.uid_well,
        uid_wellbore=None,
    )
    return _object_view(item)


@router.patch("/objects/{object_type}/{uid}", response_model=ObjectView)
async def edit_object(
    object_type: str,
    uid: str,
    payload: ObjectEditRequest,
    request: Request,
    auth: AuthContext = Depends(require_permission(AdminPermission.OBJECTS_EDIT_SCOPED)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
    uid_well: str | None = None,
    uid_wellbore: str | None = None,
    owner: str | None = OwnerQuery,
) -> ObjectView:
    sensitive = bool(set(payload.changes) & SENSITIVE_FIELDS)
    if sensitive:
        require_recent_auth(request, auth)
    now = request.app.state.container.clock.now()
    item = await services.inventory.update_fields(
        object_type,
        uid,
        payload.changes,
        changed_at=now,
        validate=services.witsml.validate_edited,
        uid_well=uid_well,
        uid_wellbore=uid_wellbore,
        principal=auth.principal,
        actor=auth.principal.name,
    )
    await audit(
        services,
        auth,
        action="object.updated",
        correlation=correlation_id(request),
        object_type=object_type,
        object_uid=uid,
        details={
            "fields": sorted(payload.changes),
            "sensitive": sensitive,
            "reason": payload.reason,
            "owner_id": owner,
        },
    )
    await notify_linked_readers(
        services,
        item.owner_id,
        change=f"cambio de datos ({', '.join(sorted(payload.changes))}) en el objeto {uid}",
        actor=auth.principal.name,
        reason=payload.reason,
    )
    return _object_view(item)


@router.post("/objects/{object_type}/{uid}/delete", response_model=MessageView)
async def delete_object(
    object_type: str,
    uid: str,
    payload: ObjectDeleteRequest,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(
        require_any_permission(
            AdminPermission.OBJECTS_DELETE, AdminPermission.OBJECTS_DELETE_SCOPED
        )
    ),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
    uid_well: str | None = None,
    uid_wellbore: str | None = None,
    owner: str | None = OwnerQuery,
) -> MessageView:
    if payload.confirmation.strip() != uid:
        raise ValidationError("La confirmación debe coincidir exactamente con el uid del objeto.")
    await _bind_target(services, auth, object_type, uid, uid_well, uid_wellbore, owner)
    # El lector vinculado solo borra objetos de su cuenta y dentro de su alcance.
    target = await services.inventory.get(
        object_type,
        uid,
        uid_well=uid_well,
        uid_wellbore=uid_wellbore,
        principal=None if auth.principal.has(AdminPermission.OBJECTS_DELETE) else auth.principal,
    )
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
        details={
            "reason": payload.reason,
            # Un lector vinculado no envía owner: la cuenta dueña es la suya.
            "owner_id": auth.principal.owner_id or owner,
        },
    )
    await notify_linked_readers(
        services,
        target.owner_id,
        change=f"borrado de {object_type} {uid} (no se puede restaurar)",
        actor=auth.principal.name,
        reason=payload.reason,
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
    return DependencyHealthView(status=await services.health.overall(), dependencies=dependencies)
