"""Configuración, identidades, roles, acceso y auditoría."""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, Query, Request, Response, status
from sqlalchemy import text

from sentinel.admin_api.audit_export import (
    export_filename,
    render_csv,
    render_json,
    resolve_timezone,
)
from sentinel.admin_api.deps import (
    AuthContext,
    audit,
    correlation_id,
    get_auth,
    get_services,
    rate_limit,
    require_csrf,
    require_permission,
    require_recent_auth,
    require_superadmin,
    user_view,
)
from sentinel.admin_api.linked_notice import notify_linked_readers
from sentinel.admin_api.schemas import (
    AccessView,
    AdminUserUpdate,
    AuditActionView,
    AuditActorView,
    AuditEventView,
    AuditPage,
    ContactUpdateRequest,
    CredentialView,
    DatabaseResourcesView,
    GrantIn,
    GrantView,
    HostResourcesView,
    InvitationCreate,
    InvitationSummaryView,
    InvitationView,
    LimitsUpdateRequest,
    MailOutboxPage,
    MailOutboxView,
    MailUpdateRequest,
    MessageView,
    PermissionView,
    ProfileSessionView,
    ReauthRequest,
    RoleView,
    RotateCredentialRequest,
    ServerConfigView,
    ServerResourcesView,
    ServiceAccountCreate,
    ServiceAccountCreatedView,
    ServiceAccountDeletedView,
    ServiceAccountDeletionImpactView,
    ServiceAccountUpdate,
    ServiceAccountView,
    ServiceInfoUpdateRequest,
    ServiceResourcesView,
    ServiceRestartRequest,
    ServiceStatusView,
    UserView,
    WebAccessInvitationView,
    WebAccessInviteRequest,
    WebAccessListView,
    WebAccessUserView,
)
from sentinel.audit_config.domain import (
    SERVICE_NAMES,
    AuditEvent,
    AuditResult,
    MailJob,
    ServerConfig,
    ServiceRecord,
)
from sentinel.bootstrap.container import RequestServices
from sentinel.identity_access.domain import (
    ALL_ADMIN_PERMISSIONS,
    ROLE_PERMISSIONS,
    AdminPermission,
    Grant,
    HumanRole,
    permissions_for_role,
)
from sentinel.identity_access.ports import AdminUserRecord, ServiceAccountRecord
from sentinel.identity_access.service import ARCHIVE_GRACE, session_reference
from sentinel.shared.errors import (
    AuthenticationError,
    ConflictError,
    PermissionDenied,
    ValidationError,
)

router = APIRouter(tags=["Administración"])


def _grant_view(grant: Grant) -> GrantView:
    return GrantView(
        object_type=grant.object_type,
        action=grant.action.value,
        uid_well=grant.uid_well,
    )


def _grant_model(grant: GrantIn) -> Grant:
    return Grant(object_type=grant.object_type, action=grant.action, uid_well=grant.uid_well)


def _account_view(account: ServiceAccountRecord) -> ServiceAccountView:
    return ServiceAccountView(
        id=account.id,
        name=account.name,
        role=account.role.value,
        enabled=account.enabled,
        grants=[_grant_view(grant) for grant in account.grants],
        # None = todos los pozos; lista vacía = solo los pozos que la cuenta crea.
        well_scope=sorted(account.well_scope) if account.well_scope is not None else None,
        created_at=account.created_at,
        last_used_at=account.last_used_at,
        rotated_at=account.rotated_at,
        can_cascade_delete=account.can_cascade_delete,
        replaced_by_id=account.replaced_by_id,
        replacement_expires_at=account.replacement_expires_at,
        archived_at=account.archived_at,
        purge_at=account.archived_at + ARCHIVE_GRACE if account.archived_at else None,
    )


def _config_view(config: ServerConfig) -> ServerConfigView:
    return ServerConfigView(
        contact_name=config.contact_name,
        contact_email=config.contact_email,
        contact_phone=config.contact_phone,
        description=config.description,
        product_name=config.product_name,
        vendor=config.vendor,
        version=config.version,
        schema_version=config.schema_version,
        api_version=config.api_version,
        setup_completed=config.setup_completed,
        max_data_nodes=config.max_data_nodes,
        max_data_points=config.max_data_points,
        growing_timeout_seconds=config.growing_timeout_seconds,
        change_detection_seconds=config.change_detection_seconds,
        max_request_latest_values=config.max_request_latest_values,
        cascaded_delete=config.cascaded_delete,
        support_uom_conversion=config.support_uom_conversion,
        mail_from=config.mail_from,
        mail_max_attempts=config.mail_max_attempts,
        mail_backoff_base_seconds=config.mail_backoff_base_seconds,
        updated_at=config.updated_at,
        updated_by=config.updated_by,
    )


def _service_view(record: ServiceRecord, *, stale: bool) -> ServiceStatusView:
    return ServiceStatusView(
        name=record.name,
        state=record.state,
        pid=record.pid,
        in_flight=record.in_flight,
        started_at=record.started_at,
        heartbeat_at=record.heartbeat_at,
        stale=stale,
        requested_generation=record.requested_generation,
        requested_at=record.requested_at,
        requested_by=record.requested_by,
        last_error=record.last_error,
        resources=_resources_view(record.metrics),
    )


def _unsupervised(record: ServiceRecord | None) -> bool:
    """Solo cuenta como sin supervisor si el proceso lo reportó (versiones previas no)."""
    return bool(record and record.metrics and record.metrics.get("supervised") is False)


def _resources_view(metrics: dict[str, Any] | None) -> ServiceResourcesView | None:
    if not metrics:
        return None
    host = metrics.get("host") or {}
    return ServiceResourcesView(
        available=bool(metrics.get("available")),
        supervised=bool(metrics.get("supervised")),
        cpu_percent=metrics.get("cpu_percent"),
        rss_bytes=metrics.get("rss_bytes"),
        threads=metrics.get("threads"),
        handles=metrics.get("handles"),
        hostname=host.get("hostname"),
        history=metrics.get("history") or [],
    )


def _hosts_view(records: list[ServiceRecord], stale: set[str]) -> list[HostResourcesView]:
    """Un equipo por nombre de host, con la medición más reciente de sus procesos."""
    hosts: dict[str, HostResourcesView] = {}
    for record in records:
        host = (record.metrics or {}).get("host")
        if not host or record.name in stale:
            continue
        name = host.get("hostname") or "equipo"
        current = hosts.get(name)
        services = (current.services if current else []) + [record.name]
        newer = current is None or (
            record.heartbeat_at is not None
            and (current.sampled_at is None or record.heartbeat_at > current.sampled_at)
        )
        if newer:
            hosts[name] = HostResourcesView(
                hostname=name,
                cpu_percent=host.get("cpu_percent", 0.0),
                cpu_count=host.get("cpu_count", 1),
                memory_total=host.get("memory_total", 0),
                memory_used=host.get("memory_used", 0),
                disk_path=host.get("disk_path", ""),
                disk_total=host.get("disk_total", 0),
                disk_used=host.get("disk_used", 0),
                sampled_at=record.heartbeat_at,
                services=services,
            )
        else:
            current.services = services
    return list(hosts.values())


# El tamaño de la base recorre sus archivos: se calcula como mucho una vez por minuto.
DATABASE_STATS_TTL_SECONDS = 60.0
_database_cache: dict[str, Any] = {"at": None, "view": None}


async def _database_view(services: RequestServices) -> DatabaseResourcesView | None:
    now = time.monotonic()
    cached_at = _database_cache["at"]
    if cached_at is not None and now - cached_at < DATABASE_STATS_TTL_SECONDS:
        return _database_cache["view"]
    try:
        row = (
            await services.session.execute(
                text(
                    "SELECT pg_database_size(current_database()), "
                    "(SELECT count(*) FROM pg_stat_activity "
                    "WHERE datname = current_database()), "
                    "current_setting('max_connections')::int"
                )
            )
        ).one()
        view = DatabaseResourcesView(
            size_bytes=int(row[0]),
            connections=int(row[1]),
            max_connections=int(row[2]),
            sampled_at=datetime.now(UTC),
        )
    except Exception:  # noqa: BLE001 - sin permisos o sin base: el panel lo omite
        view = None
    _database_cache.update(at=now, view=view)
    return view


def _audit_view(event: AuditEvent) -> AuditEventView:
    return AuditEventView(
        id=event.id or 0,
        occurred_at=event.occurred_at,
        actor_id=event.actor_id,
        actor_name=event.actor_name,
        channel=event.channel.value,
        action=event.action,
        object_type=event.object_type,
        object_uid=event.object_uid,
        result=event.result.value,
        correlation_id=event.correlation_id,
        duration_ms=event.duration_ms,
        details=event.details,
    )


# ----------------------------------------------------------------------
# Configuración del servidor
# ----------------------------------------------------------------------
@router.get("/server-config", response_model=ServerConfigView)
async def get_server_config(
    _: AuthContext = Depends(get_auth),
    services: RequestServices = Depends(get_services),
) -> ServerConfigView:
    return _config_view(await services.config.get())


@router.put("/server-config/contact", response_model=ServerConfigView)
async def update_contact(
    payload: ContactUpdateRequest,
    request: Request,
    auth: AuthContext = Depends(require_superadmin),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ServerConfigView:
    config = await services.config.update_contact(
        email=payload.contact_email,
        phone=payload.contact_phone,
        actor=auth.principal.name,
    )
    await audit(
        services,
        auth,
        action="server-config.contact.updated",
        correlation=correlation_id(request),
    )
    return _config_view(config)


@router.put("/server-config/limits", response_model=ServerConfigView)
async def update_limits(
    payload: LimitsUpdateRequest,
    request: Request,
    auth: AuthContext = Depends(require_superadmin),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ServerConfigView:
    """Límites operativos de WMLS. Solo superadministrador; cada cambio queda auditado."""
    config = await services.config.update_limits(
        max_data_nodes=payload.max_data_nodes,
        max_data_points=payload.max_data_points,
        growing_timeout_seconds=payload.growing_timeout_seconds,
        change_detection_seconds=payload.change_detection_seconds,
        max_request_latest_values=payload.max_request_latest_values,
        actor=auth.principal.name,
    )
    await audit(
        services,
        auth,
        action="server-config.limits.updated",
        correlation=correlation_id(request),
        details={
            "max_data_nodes": payload.max_data_nodes,
            "max_data_points": payload.max_data_points,
            "growing_timeout_seconds": payload.growing_timeout_seconds,
            "change_detection_seconds": payload.change_detection_seconds,
            "max_request_latest_values": payload.max_request_latest_values,
        },
    )
    return _config_view(config)


@router.put("/server-config/mail", response_model=ServerConfigView)
async def update_mail(
    payload: MailUpdateRequest,
    request: Request,
    auth: AuthContext = Depends(require_superadmin),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ServerConfigView:
    """Remitente y reintentos del correo. Credenciales SMTP siguen siendo de entorno."""
    config = await services.config.update_mail(
        mail_from=payload.mail_from,
        max_attempts=payload.mail_max_attempts,
        backoff_base_seconds=payload.mail_backoff_base_seconds,
        actor=auth.principal.name,
    )
    await audit(
        services,
        auth,
        action="server-config.mail.updated",
        correlation=correlation_id(request),
        details={
            "mail_from": payload.mail_from,
            "mail_max_attempts": payload.mail_max_attempts,
            "mail_backoff_base_seconds": payload.mail_backoff_base_seconds,
        },
    )
    return _config_view(config)


@router.get("/server-config/services", response_model=list[ServiceStatusView])
async def list_service_status(
    _: AuthContext = Depends(require_permission(AdminPermission.HEALTH_READ)),
    services: RequestServices = Depends(get_services),
) -> list[ServiceStatusView]:
    records = await services.services.list_services()
    return [_service_view(record, stale=services.services.is_stale(record)) for record in records]


@router.get("/server-config/resources", response_model=ServerResourcesView)
async def server_resources(
    _: AuthContext = Depends(require_permission(AdminPermission.HEALTH_READ)),
    services: RequestServices = Depends(get_services),
) -> ServerResourcesView:
    """Estado y consumo de cada servicio, del equipo y de PostgreSQL.

    Barato a propósito: lee las filas que los procesos ya escriben en su heartbeat y
    reutiliza el tamaño de la base durante un minuto.
    """
    records = await services.services.list_services()
    stale = {record.name for record in records if services.services.is_stale(record)}
    return ServerResourcesView(
        services=[_service_view(record, stale=record.name in stale) for record in records],
        hosts=_hosts_view(records, stale),
        database=await _database_view(services),
    )


@router.post("/server-config/restart", response_model=list[ServiceStatusView], status_code=202)
async def restart_services(
    payload: ServiceRestartRequest,
    request: Request,
    auth: AuthContext = Depends(require_superadmin),
    _: AuthContext = Depends(require_csrf),
    __: AuthContext = Depends(require_recent_auth),
    services: RequestServices = Depends(get_services),
) -> list[ServiceStatusView]:
    """Solicita el reinicio de uno o de todos los servicios.

    Cada proceso espera a que sus operaciones en curso terminen antes de salir; si no
    terminan a tiempo, cancela el reinicio y lo reporta en su estado.
    """
    names = list(SERVICE_NAMES) if payload.service == "all" else [payload.service]
    # Un proceso sin supervisor sale y nadie lo vuelve a levantar: no se le pide reiniciar.
    current = {record.name: record for record in await services.services.list_services()}
    unsupervised = [name for name in names if _unsupervised(current.get(name))]
    if payload.service != "all" and unsupervised:
        raise ConflictError(
            "Este servicio se inició sin supervisor: un reinicio lo detendría sin volver a "
            "levantarlo. Reinícielo en el servidor."
        )
    names = [name for name in names if name not in unsupervised]
    if not names:
        raise ConflictError(
            "Ningún servicio corre bajo el supervisor; reinícielos en el servidor."
        )
    records = await services.services.request_restart(names, actor=auth.principal.name)
    await audit(
        services,
        auth,
        action="server-config.restart.requested",
        correlation=correlation_id(request),
        details={"services": names, "skipped_unsupervised": unsupervised},
    )
    return [_service_view(record, stale=services.services.is_stale(record)) for record in records]


@router.put("/server-config/service-info", response_model=ServerConfigView)
async def update_service_info(
    payload: ServiceInfoUpdateRequest,
    request: Request,
    auth: AuthContext = Depends(require_superadmin),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ServerConfigView:
    config = await services.config.update_service_info(
        name=payload.name,
        description=payload.description,
        actor=auth.principal.name,
    )
    await audit(
        services,
        auth,
        action="server-config.service-info.updated",
        correlation=correlation_id(request),
    )
    return _config_view(config)


# ----------------------------------------------------------------------
# Cuentas de servicio y credenciales
# ----------------------------------------------------------------------
async def _require_known_wells(services: RequestServices, uids: list[str] | None) -> None:
    """El alcance por pozo solo puede apuntar a pozos que existen en el inventario."""
    if not uids:
        return
    missing = await services.inventory.unknown_wells(uids)
    if missing:
        raise ValidationError(
            "Pozos no encontrados en el inventario: " + ", ".join(missing)
        )


@router.get("/service-accounts", response_model=list[ServiceAccountView])
async def list_service_accounts(
    include_archived: bool = Query(default=False),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    services: RequestServices = Depends(get_services),
) -> list[ServiceAccountView]:
    accounts = await services.identities.list_service_accounts(include_archived=include_archived)
    return [_account_view(item) for item in accounts]


def _require_scope_not_assigned(well_scope: list[str] | None) -> None:
    """El alcance no se asigna a mano: una cuenta gana pozos solo al crearlos.

    Se acepta ``null`` (todos los pozos) y ``[]`` (ningún pozo). Una lista con pozos
    existentes se rechaza.
    """
    if well_scope:
        raise ValidationError(
            "El alcance no se asigna a mano: la cuenta obtiene pozos al crearlos. "
            "Use una lista vacía o null."
        )


@router.post(
    "/service-accounts",
    response_model=ServiceAccountCreatedView,
    status_code=status.HTTP_201_CREATED,
)
async def create_service_account(
    payload: ServiceAccountCreate,
    request: Request,
    auth: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ServiceAccountCreatedView:
    replaces = (
        await services.identities.get_service_account(payload.replaces_account_id)
        if payload.replaces_account_id
        else None
    )
    _require_scope_not_assigned(payload.well_scope)
    account, secret = await services.identities.create_service_account(
        name=payload.name,
        role=payload.role,
        grants=[_grant_model(grant) for grant in payload.grants],
        # Lista vacía NO significa todos los pozos: solo null lo significa.
        well_scope=set(payload.well_scope) if payload.well_scope is not None else None,
        can_cascade_delete=payload.can_cascade_delete,
        replaces=replaces,
        replacement_grace=timedelta(days=payload.replacement_grace_days),
        credential=payload.credential,
    )
    await audit(
        services,
        auth,
        action="service-account.created",
        correlation=correlation_id(request),
        object_type="service_account",
        object_uid=account.id,
        details={
            "name": account.name,
            "role": account.role.value,
            "can_cascade_delete": account.can_cascade_delete,
            "replaces": payload.replaces_account_id,
            "credential_source": "generated" if secret is not None else "admin",
        },
    )
    if secret is None:
        credential = CredentialView(
            secret=None,
            message=(
                "Credencial definida por el administrador. "
                "No se muestra ni se guarda en texto claro."
            ),
        )
    else:
        credential = CredentialView(secret=secret)
    return ServiceAccountCreatedView(account=_account_view(account), credential=credential)


@router.get("/service-accounts/{account_id}", response_model=ServiceAccountView)
async def get_service_account(
    account_id: str,
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    services: RequestServices = Depends(get_services),
) -> ServiceAccountView:
    return _account_view(await services.identities.get_service_account(account_id))


_CHANGE_LABELS = {
    "enabled": "estado (habilitada o deshabilitada)",
    "role": "rol",
    "grants": "permisos",
    "well_scope": "alcance de pozos",
    "can_cascade_delete": "borrado en cascada",
}


@router.patch("/service-accounts/{account_id}", response_model=ServiceAccountView)
async def update_service_account(
    account_id: str,
    payload: ServiceAccountUpdate,
    request: Request,
    auth: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ServiceAccountView:
    scope_given = "well_scope" in payload.model_fields_set
    _require_scope_not_assigned(payload.well_scope)
    account = await services.identities.update_service_account(
        account_id,
        enabled=payload.enabled,
        grants=(
            [_grant_model(grant) for grant in payload.grants]
            if payload.grants is not None
            else None
        ),
        set_scope=scope_given,
        well_scope=set(payload.well_scope) if payload.well_scope is not None else None,
        role=payload.role,
        can_cascade_delete=payload.can_cascade_delete,
    )
    await audit(
        services,
        auth,
        action="service-account.updated",
        correlation=correlation_id(request),
        object_type="service_account",
        object_uid=account.id,
        details={
            "enabled": account.enabled,
            "role": account.role.value,
            "can_cascade_delete": account.can_cascade_delete,
        },
    )
    # Sin esto se confirma después de responder, y la siguiente petición (la recarga del
    # panel o un borrado por SOAP) podría usar todavía los permisos anteriores.
    changed = [
        _CHANGE_LABELS[name]
        for name in ("enabled", "role", "grants", "well_scope", "can_cascade_delete")
        if name in payload.model_fields_set and getattr(payload, name) is not None
    ]
    if changed:
        await notify_linked_readers(
            services,
            account.id,
            change="cambio de " + ", ".join(changed) + " de la cuenta",
            actor=auth.principal.name,
        )
    await services.session.commit()
    return _account_view(account)


@router.post(
    "/service-accounts/{account_id}/rotate-credential",
    response_model=CredentialView,
)
async def rotate_credential(
    account_id: str,
    request: Request,
    payload: RotateCredentialRequest | None = None,
    auth: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> CredentialView:
    credential = payload.credential if payload else None
    secret = await services.identities.rotate_credential(account_id, credential=credential)
    await audit(
        services,
        auth,
        action="service-account.credential.rotated",
        correlation=correlation_id(request),
        object_type="service_account",
        object_uid=account_id,
        details={"credential_source": "generated" if secret is not None else "admin"},
    )
    # Quien usa la cuenta desde el panel debe enterarse, sin recibir la credencial.
    account = await services.identities.get_service_account(account_id)
    for linked in await services.identities.linked_users(account_id):
        await services.mail.enqueue_credential_rotated(
            linked.email, account.name, generated=secret is not None
        )
    if secret is None:
        return CredentialView(
            secret=None,
            message=(
                "Credencial definida por el administrador. "
                "No se muestra ni se guarda en texto claro."
            ),
        )
    return CredentialView(secret=secret)


@router.get(
    "/service-accounts/{account_id}/deletion-impact",
    response_model=ServiceAccountDeletionImpactView,
)
async def service_account_deletion_impact(
    account_id: str,
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    services: RequestServices = Depends(get_services),
) -> ServiceAccountDeletionImpactView:
    """Lo que cambia al eliminar la cuenta, para mostrarlo antes de confirmar."""
    account = await services.identities.get_service_account(account_id)
    linked = await services.identities.linked_users(account_id)
    return ServiceAccountDeletionImpactView(
        name=account.name,
        owned_objects=await services.repos.assignments.count_owned(account_id),
        linked_users=sorted(user.display_name for user in linked),
    )


@router.delete("/service-accounts/{account_id}", response_model=ServiceAccountDeletedView)
async def delete_service_account(
    account_id: str,
    payload: ReauthRequest,
    request: Request,
    auth: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> ServiceAccountDeletedView:
    """Elimina la cuenta de forma permanente. Siempre pide la contraseña, aunque la sesión
    sea reciente: no se puede deshacer.

    Los objetos de la cuenta no se borran: quedan sin asignar para reasignarlos.
    """
    rate_limit(request, "service-account-delete", limit=10)
    correlation = correlation_id(request)
    try:
        await services.identities.reauthenticate(
            user_id=auth.principal.id,
            password=payload.password,
            token_hash=auth.session.token_hash,
        )
    except AuthenticationError:
        await audit(
            services,
            auth,
            action="service-account.delete.reauth-failed",
            correlation=correlation,
            result=AuditResult.DENIED,
            object_type="service_account",
            object_uid=account_id,
        )
        # El intento fallido y su registro deben quedar aunque la petición falle.
        await services.session.commit()
        raise
    released = await services.repos.assignments.release_owner(account_id)
    account = await services.identities.delete_service_account(account_id)
    await audit(
        services,
        auth,
        action="service-account.deleted",
        correlation=correlation,
        object_type="service_account",
        object_uid=account.id,
        details={
            "name": account.name,
            "role": account.role.value,
            "released_objects": released,
        },
    )
    return ServiceAccountDeletedView(name=account.name, released_objects=released)


@router.post(
    "/service-accounts/{account_id}/revoke-credential",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def revoke_credential(
    account_id: str,
    request: Request,
    auth: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> None:
    await services.identities.revoke_credential(account_id)
    await audit(
        services,
        auth,
        action="service-account.credential.revoked",
        correlation=correlation_id(request),
        object_type="service_account",
        object_uid=account_id,
    )
    await notify_linked_readers(
        services,
        account_id,
        change="credencial revocada: la cuenta no puede conectarse hasta asignarle una nueva",
        actor=auth.principal.name,
    )


# ----------------------------------------------------------------------
# Usuarios administrativos e invitaciones
# ----------------------------------------------------------------------
def _guard_superadmin(auth: AuthContext, *roles: HumanRole | None) -> None:
    """Solo un superadministrador asigna ese rol o modifica a quien ya lo tiene."""
    if HumanRole.SUPERADMIN in roles:
        require_superadmin(auth)


async def _guard_superadmin_target(
    services: RequestServices, auth: AuthContext, user_id: str
) -> None:
    target = await services.identities.get_admin_user(user_id)
    _guard_superadmin(auth, target.role)


def _guard_grant(auth: AuthContext, permissions: list[str] | None) -> None:
    """Solo se conceden permisos que quien opera tiene (el superadministrador, todos)."""
    if not all(auth.principal.has(permission) for permission in permissions or ()):
        raise PermissionDenied("No puede conceder permisos que usted no tiene.")


def _guard_role(auth: AuthContext, role: HumanRole) -> None:
    """Solo se asigna un rol cuyos permisos quien opera tiene completos."""
    _guard_grant(auth, sorted(permissions_for_role(role.value)))


async def _guard_replacement(
    services: RequestServices, auth: AuthContext, email: str
) -> None:
    """Sustituir una invitación equivale a reenviarla: exige el permiso de reenvío."""
    if auth.principal.has(AdminPermission.INVITATIONS_RESEND):
        return
    if await services.identities.replaces_invitation(email):
        raise PermissionDenied(
            "Ese correo ya tiene una invitación. Sustituirla requiere el permiso para "
            "reenviar invitaciones."
        )


async def _guard_self_change(
    services: RequestServices, auth: AuthContext, user_id: str, payload: AdminUserUpdate
) -> None:
    """Nadie cambia su propio rol, permisos ni estado; reenviar los actuales sí se admite."""
    if user_id != auth.principal.id:
        return
    current = await services.identities.get_admin_user(user_id)
    if (
        (payload.role is not None and payload.role != current.role)
        or (payload.enabled is not None and payload.enabled != current.enabled)
        or (
            payload.permissions is not None
            and set(payload.permissions) != set(current.permissions)
        )
    ):
        raise PermissionDenied("No puede cambiar su propio rol, permisos o estado.")


@router.get("/admin-users", response_model=list[UserView])
async def list_admin_users(
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    services: RequestServices = Depends(get_services),
) -> list[UserView]:
    return [user_view(user) for user in await services.identities.list_admin_users()]


@router.get("/admin-users/{user_id}", response_model=UserView)
async def get_admin_user(
    user_id: str,
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    services: RequestServices = Depends(get_services),
) -> UserView:
    return user_view(await services.identities.get_admin_user(user_id))


@router.patch("/admin-users/{user_id}", response_model=UserView)
async def update_admin_user(
    user_id: str,
    payload: AdminUserUpdate,
    request: Request,
    auth: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    _: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> UserView:
    _guard_superadmin(auth, payload.role)
    await _guard_superadmin_target(services, auth, user_id)
    await _guard_self_change(services, auth, user_id, payload)
    # La interfaz reenvía rol y permisos aunque no cambien: solo un cambio real de acceso
    # exige reautenticación y tener lo que se concede. Nombre y estado no.
    current = await services.identities.get_admin_user(user_id)
    role_changes = payload.role is not None and payload.role != current.role
    permissions_change = payload.permissions is not None and set(payload.permissions) != set(
        current.permissions
    )
    access_changes = role_changes or permissions_change
    if access_changes:
        require_recent_auth(request, auth)
        if role_changes:
            _guard_role(auth, payload.role)
        _guard_grant(auth, payload.permissions)
    user = await services.identities.update_admin_user(
        user_id,
        enabled=payload.enabled,
        role=payload.role,
        permissions=set(payload.permissions) if payload.permissions is not None else None,
        display_name=payload.display_name,
    )
    await audit(
        services,
        auth,
        action="admin-user.updated",
        correlation=correlation_id(request),
        object_type="admin_user",
        object_uid=user.id,
        details={
            "enabled": user.enabled,
            "role": user.role.value,
            **({"reauthenticated": True} if access_changes else {}),
        },
    )
    return user_view(user)


@router.get("/admin-users/{user_id}/sessions", response_model=list[ProfileSessionView])
async def admin_list_user_sessions(
    user_id: str,
    auth: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    services: RequestServices = Depends(get_services),
) -> list[ProfileSessionView]:
    await services.identities.get_admin_user(user_id)
    sessions = await services.identities.list_own_sessions(user_id)
    return [
        ProfileSessionView(
            reference=session_reference(item.token_hash),
            created_at=item.created_at,
            authenticated_at=item.authenticated_at,
            expires_at=item.expires_at,
            current=item.token_hash == auth.session.token_hash,
        )
        for item in sessions
    ]


@router.delete(
    "/admin-users/{user_id}/sessions/{reference}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def admin_revoke_user_session(
    user_id: str,
    reference: str,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> Response:
    target = await services.identities.get_admin_user(user_id)
    _guard_superadmin(auth, target.role)
    await services.identities.revoke_own_session(
        user_id=user_id,
        reference=reference,
        current_token_hash=auth.session.token_hash,
    )
    await audit(
        services,
        auth,
        action="admin-user.session.revoked",
        correlation=correlation_id(request),
        object_type="admin_user",
        object_uid=user_id,
        details={"target": target.email, "reference": reference},
    )
    await services.mail.enqueue_sessions_closed(target.email, 1)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/admin-users/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_admin_user(
    user_id: str,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> Response:
    await _guard_superadmin_target(services, auth, user_id)
    user = await services.identities.delete_admin_user(user_id, auth.principal.id)
    await services.mail.enqueue_account_deleted(user.email)
    await audit(
        services,
        auth,
        action="admin-user.deleted",
        correlation=correlation_id(request),
        object_type="admin_user",
        object_uid=user_id,
        details={"target": user.email, "role": user.role.value},
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/admin-users/{user_id}/reset-password", response_model=MessageView)
async def admin_reset_user_password(
    user_id: str,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> MessageView:
    if user_id == auth.principal.id:
        raise ConflictError(
            "Para cambiar su propia contraseña use la sección Mi cuenta."
        )
    await _guard_superadmin_target(services, auth, user_id)
    # El enlace va por correo; nunca se devuelve ni se muestra en pantalla.
    # Se revisa el origen antes de crear el token: si falla, no queda un token sin enviar.
    services.mail.require_public_origin()
    token, user = await services.identities.admin_password_reset(user_id)
    await services.mail.enqueue_recovery(user.email, token)
    await audit(
        services,
        auth,
        action="admin-user.password-reset-requested",
        correlation=correlation_id(request),
        object_type="admin_user",
        object_uid=user_id,
        details={"target": user.email},
    )
    return MessageView(message="Se envió un enlace de restablecimiento al correo del usuario.")


@router.post("/admin-users/{user_id}/sessions/revoke-all", response_model=MessageView)
async def admin_revoke_all_user_sessions(
    user_id: str,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> MessageView:
    target = await services.identities.get_admin_user(user_id)
    _guard_superadmin(auth, target.role)
    # Conserva la sesión actual solo si el objetivo es quien opera; en otro caso no afecta.
    closed = await services.identities.revoke_other_own_sessions(
        user_id=user_id, current_token_hash=auth.session.token_hash
    )
    await audit(
        services,
        auth,
        action="admin-user.sessions.revoked",
        correlation=correlation_id(request),
        object_type="admin_user",
        object_uid=user_id,
        details={"target": target.email, "closed": closed},
    )
    if closed:
        await services.mail.enqueue_sessions_closed(target.email, closed)
    return MessageView(message=f"Se cerraron {closed} sesión(es) de {target.email}.")


@router.get("/invitations", response_model=list[InvitationSummaryView])
async def list_invitations(
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    services: RequestServices = Depends(get_services),
) -> list[InvitationSummaryView]:
    pending = await services.identities.list_pending_invitations()
    return [
        InvitationSummaryView(
            id=item.id,
            email=item.email,
            role=item.role.value,
            created_by=item.created_by,
            created_at=item.created_at,
            expires_at=item.expires_at,
        )
        for item in pending
    ]


@router.post(
    "/invitations",
    response_model=InvitationView,
    status_code=status.HTTP_201_CREATED,
)
async def create_invitation(
    payload: InvitationCreate,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> InvitationView:
    _guard_superadmin(auth, payload.role)
    _guard_role(auth, payload.role)
    _guard_grant(auth, payload.permissions)
    await _guard_replacement(services, auth, payload.email)
    services.mail.require_public_origin()
    invitation, token = await services.identities.create_invitation(
        email=payload.email,
        role=payload.role,
        created_by=auth.principal.id,
        permissions=set(payload.permissions) if payload.permissions else None,
    )
    await services.mail.enqueue_invitation(invitation.email, token)
    await audit(
        services,
        auth,
        action="invitation.created",
        correlation=correlation_id(request),
        object_type="invitation",
        object_uid=invitation.id,
        details={
            "email": invitation.email,
            "role": invitation.role.value,
            "reauthenticated": True,
        },
    )
    settings = request.app.state.container.settings
    return InvitationView(
        id=invitation.id,
        email=invitation.email,
        role=invitation.role.value,
        expires_at=invitation.expires_at,
        token=token if settings.is_development else None,
    )


@router.post(
    "/invitations/{invitation_id}/revoke",
    response_model=InvitationSummaryView,
)
async def revoke_invitation(
    invitation_id: str,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> InvitationSummaryView:
    pending = await services.identities.list_pending_invitations()
    _guard_superadmin(auth, *(item.role for item in pending if item.id == invitation_id))
    invitation = await services.identities.revoke_invitation(invitation_id)
    await audit(
        services,
        auth,
        action="invitation.revoked",
        correlation=correlation_id(request),
        object_type="invitation",
        object_uid=invitation.id,
        details={"email": invitation.email, "role": invitation.role.value},
    )
    return InvitationSummaryView(
        id=invitation.id,
        email=invitation.email,
        role=invitation.role.value,
        created_by=invitation.created_by,
        created_at=invitation.created_at,
        expires_at=invitation.expires_at,
    )


@router.post(
    "/invitations/{invitation_id}/resend",
    response_model=InvitationView,
    status_code=status.HTTP_201_CREATED,
)
async def resend_invitation(
    invitation_id: str,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.INVITATIONS_RESEND)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> InvitationView:
    pending = await services.identities.list_pending_invitations()
    for item in (item for item in pending if item.id == invitation_id):
        _guard_superadmin(auth, item.role)
        _guard_role(auth, item.role)
        if item.role == HumanRole.ADMIN:
            _guard_grant(auth, sorted(item.permissions))
    services.mail.require_public_origin()
    invitation, token = await services.identities.resend_invitation(
        invitation_id, created_by=auth.principal.id
    )
    await services.mail.enqueue_invitation(invitation.email, token)
    await audit(
        services,
        auth,
        action="invitation.resent",
        correlation=correlation_id(request),
        object_type="invitation",
        object_uid=invitation_id,
        details={
            "email": invitation.email,
            "role": invitation.role.value,
            "replaced_by": invitation.id,
            "reauthenticated": True,
        },
    )
    settings = request.app.state.container.settings
    return InvitationView(
        id=invitation.id,
        email=invitation.email,
        role=invitation.role.value,
        expires_at=invitation.expires_at,
        token=token if settings.is_development else None,
    )


# ----------------------------------------------------------------------
# Roles, permisos y acceso efectivo
# ----------------------------------------------------------------------
@router.get("/roles", response_model=list[RoleView])
async def list_roles(
    _: AuthContext = Depends(require_permission(AdminPermission.ROLES_READ)),
) -> list[RoleView]:
    return [
        RoleView(name=role, permissions=sorted(permissions))
        for role, permissions in ROLE_PERMISSIONS.items()
    ]


@router.get("/permissions", response_model=list[PermissionView])
async def list_permissions(
    _: AuthContext = Depends(require_permission(AdminPermission.ROLES_READ)),
) -> list[PermissionView]:
    return [PermissionView(name=name) for name in sorted(ALL_ADMIN_PERMISSIONS)]


@router.get("/access", response_model=list[AccessView])
async def list_access(
    auth: AuthContext = Depends(require_permission(AdminPermission.ROLES_READ)),
    services: RequestServices = Depends(get_services),
) -> list[AccessView]:
    # El operador consulta roles, pero no recibe correos de otras identidades.
    summary = auth.principal.role == HumanRole.OPERATOR.value
    result: list[AccessView] = []
    for user in await services.identities.list_admin_users():
        result.append(_admin_access(user, summary=summary))
    for account in await services.identities.list_service_accounts():
        result.append(
            AccessView(
                identity=account.name,
                kind="service",
                role=account.role.value,
                permissions=[],
                grants=[_grant_view(grant) for grant in account.grants],
                summary=summary,
            )
        )
    return result


def _admin_access(user: AdminUserRecord, *, summary: bool) -> AccessView:
    identity = user.email
    if summary:
        # Sin nombre propio, el nombre visible guardado es el correo.
        identity = "Nombre no disponible" if "@" in user.display_name else user.display_name
    return AccessView(
        summary=summary,
        identity=identity,
        kind="human",
        role=user.role.value,
        permissions=sorted(user.permissions),
        grants=[],
    )


# ----------------------------------------------------------------------
# Auditoría
# ----------------------------------------------------------------------
@router.get("/audit-events", response_model=AuditPage)
async def search_audit_events(
    _: AuthContext = Depends(require_permission(AdminPermission.AUDIT_READ)),
    services: RequestServices = Depends(get_services),
    limit: int = Query(default=50, ge=1, le=200),
    cursor: int | None = Query(default=None, ge=1),
    after_id: int | None = Query(default=None, ge=0),
    actor: str | None = None,
    action: str | None = None,
    object_type: str | None = None,
    object_uid: str | None = None,
    result: str | None = None,
    correlation_id_value: str | None = Query(default=None, alias="correlation_id"),
    start: datetime | None = None,
    end: datetime | None = None,
    identity_kind: str | None = Query(default=None, pattern="^(human|service|system)$"),
) -> AuditPage:
    events, next_cursor = await services.audit.search(
        identity_kind=identity_kind,
        limit=limit,
        cursor=cursor,
        after_id=after_id,
        actor=actor,
        action=action,
        object_type=object_type,
        object_uid=object_uid,
        result=result,
        correlation_id=correlation_id_value,
        start=start,
        end=end,
    )
    return AuditPage(items=[_audit_view(event) for event in events], next_cursor=next_cursor)


AUDIT_EXPORT_MAX_EVENTS = 50_000


@router.get("/audit-events/actors", response_model=list[AuditActorView])
async def list_audit_actors(
    _: AuthContext = Depends(require_permission(AdminPermission.AUDIT_READ)),
    services: RequestServices = Depends(get_services),
) -> list[AuditActorView]:
    """Cuentas y personas que aparecen en la auditoría, la más reciente primero."""
    actors = await services.audit.actors()
    return [
        AuditActorView(
            actor_name=actor.actor_name,
            channels=list(actor.channels),
            events=actor.events,
            last_event_at=actor.last_event_at,
        )
        for actor in actors
    ]


@router.get("/audit-events/actions", response_model=list[AuditActionView])
async def list_audit_actions(
    _: AuthContext = Depends(require_permission(AdminPermission.AUDIT_READ)),
    services: RequestServices = Depends(get_services),
) -> list[AuditActionView]:
    """Acciones que aparecen en la auditoría, para ofrecerlas como filtro."""
    return [
        AuditActionView(action=action, events=events)
        for action, events in await services.audit.actions()
    ]


@router.get("/audit-events/export")
async def export_audit_events(
    request: Request,
    auth: AuthContext = Depends(require_permission(AdminPermission.AUDIT_READ)),
    services: RequestServices = Depends(get_services),
    export_format: str = Query(alias="format", pattern="^(json|csv)$"),
    actor: str | None = Query(default=None, max_length=255),
    action: str | None = Query(default=None, max_length=160),
    object_type: str | None = Query(default=None, max_length=32),
    object_uid: str | None = Query(default=None, max_length=128),
    result: str | None = Query(default=None, pattern="^(success|denied|error)$"),
    correlation_id_value: str | None = Query(default=None, alias="correlation_id"),
    start: datetime | None = None,
    end: datetime | None = None,
    identity_kind: str | None = Query(default=None, pattern="^(human|service|system)$"),
    tz: str | None = Query(default=None, max_length=64),
    utc_offset: int | None = Query(default=None, ge=-840, le=840),
) -> Response:
    filters = {
        "actor": actor or None,
        "action": action or None,
        "object_type": object_type or None,
        "object_uid": object_uid or None,
        "result": result or None,
        "correlation_id": correlation_id_value or None,
        "start": start,
        "end": end,
        "identity_kind": identity_kind or None,
    }
    events, truncated = await services.audit.collect(
        max_events=AUDIT_EXPORT_MAX_EVENTS, **filters
    )
    now = datetime.now(UTC)
    if export_format == "json":
        body = render_json(
            events,
            filters={
                key: value.isoformat() if isinstance(value, datetime) else value
                for key, value in filters.items()
            },
            truncated=truncated,
            max_events=AUDIT_EXPORT_MAX_EVENTS,
            generated_at=now,
            generated_by=auth.principal.name,
        )
        media_type = "application/json; charset=utf-8"
    else:
        body = render_csv(events, zone=resolve_timezone(tz, utc_offset))
        media_type = "text/csv; charset=utf-8"
    await audit(
        services,
        auth,
        action="audit.exported",
        correlation=correlation_id(request),
        details={
            "format": export_format,
            "actor_filter": actor,
            "identity_kind_filter": identity_kind,
            "events": len(events),
            "truncated": truncated,
        },
    )
    filename = export_filename(actor, export_format, now)
    return Response(
        content=body,
        media_type=media_type,
        headers={
            "content-disposition": f'attachment; filename="{filename}"',
            "x-audit-events": str(len(events)),
            "x-audit-truncated": "true" if truncated else "false",
            "cache-control": "no-store",
        },
    )


def _mask_email(address: str) -> str:
    local, at, domain = address.partition("@")
    return f"{local[:1]}***{at}{domain}"


def _mail_view(job: MailJob, auth: AuthContext) -> MailOutboxView:
    # El destinatario completo solo lo ven superadministrador y administrador de seguridad.
    full_access = (
        auth.principal.is_superadmin
        or auth.principal.role == HumanRole.SECURITY_ADMIN.value
    )
    return MailOutboxView(
        id=job.id,
        kind=job.kind,
        recipient=job.recipient if full_access else _mask_email(job.recipient),
        subject=job.subject,
        status=job.status,
        attempts=job.attempts,
        next_attempt_at=job.next_attempt_at,
        last_error=job.last_error,
        created_at=job.created_at,
    )


@router.get("/mail-outbox", response_model=MailOutboxPage)
async def list_mail_outbox(
    auth: AuthContext = Depends(require_permission(AdminPermission.HEALTH_READ)),
    services: RequestServices = Depends(get_services),
    job_status: str | None = Query(
        default=None, alias="status", pattern="^(pending|sending|sent|failed)$"
    ),
    kind: str | None = Query(default=None, max_length=32),
    before: datetime | None = None,
    limit: int = Query(default=50, ge=1, le=200),
) -> MailOutboxPage:
    jobs = await services.mail.list_jobs(
        status=job_status, kind=kind, before=before, limit=limit
    )
    next_cursor = jobs[-1].created_at if len(jobs) == limit else None
    items = [_mail_view(job, auth) for job in jobs]
    return MailOutboxPage(items=items, next_cursor=next_cursor)


@router.post("/mail-outbox/{job_id}/retry", response_model=MailOutboxView)
async def retry_mail_outbox(
    job_id: str,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> MailOutboxView:
    job = await services.mail.retry_job(job_id)
    await audit(
        services,
        auth,
        action="mail.retried",
        correlation=correlation_id(request),
        object_type="mail_outbox",
        object_uid=job_id,
        details={"kind": job.kind},
    )
    return _mail_view(job, auth)


@router.get("/mail-outbox/pending", response_model=MessageView)
async def mail_outbox_status(
    _: AuthContext = Depends(require_permission(AdminPermission.HEALTH_READ)),
    services: RequestServices = Depends(get_services),
) -> MessageView:
    pending = await services.repos.mail.pending_count()
    return MessageView(message=f"Correos pendientes: {pending}")


@router.get(
    "/service-accounts/{account_id}/web-access",
    response_model=WebAccessListView,
)
async def list_web_access(
    account_id: str,
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    services: RequestServices = Depends(get_services),
) -> WebAccessListView:
    users, pending = await services.identities.list_web_access(account_id)
    return WebAccessListView(
        users=[
            WebAccessUserView(
                id=user.id,
                email=user.email,
                display_name=user.display_name,
                enabled=user.enabled,
            )
            for user in users
        ],
        invitations=[
            WebAccessInvitationView(
                id=item.id,
                email=item.email,
                created_at=item.created_at,
                expires_at=item.expires_at,
            )
            for item in pending
        ],
    )


@router.post(
    "/service-accounts/{account_id}/web-access",
    response_model=InvitationView,
    status_code=status.HTTP_201_CREATED,
)
async def invite_web_access(
    account_id: str,
    payload: WebAccessInviteRequest,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> InvitationView:
    _guard_role(auth, HumanRole.LINKED_READER)
    await _guard_replacement(services, auth, payload.email)
    services.mail.require_public_origin()
    invitation, token = await services.identities.invite_linked_user(
        account_id=account_id,
        email=payload.email,
        created_by=auth.principal.id,
    )
    await services.mail.enqueue_invitation(invitation.email, token)
    await audit(
        services,
        auth,
        action="service-account.web-access.invited",
        correlation=correlation_id(request),
        object_type="service_account",
        object_uid=account_id,
        details={"email": invitation.email, "reauthenticated": True},
    )
    await notify_linked_readers(
        services,
        account_id,
        change="se invitó a una persona nueva como lector vinculado",
        actor=auth.principal.name,
    )
    settings = request.app.state.container.settings
    return InvitationView(
        id=invitation.id,
        email=invitation.email,
        role=invitation.role.value,
        expires_at=invitation.expires_at,
        token=token if settings.is_development else None,
    )


@router.delete(
    "/service-accounts/{account_id}/web-access/{user_id}",
    response_model=MessageView,
)
async def remove_web_access(
    account_id: str,
    user_id: str,
    request: Request,
    auth: AuthContext = Depends(require_recent_auth),
    _: AuthContext = Depends(require_permission(AdminPermission.IDENTITY_WRITE)),
    __: AuthContext = Depends(require_csrf),
    services: RequestServices = Depends(get_services),
) -> MessageView:
    user = await services.identities.remove_web_access(account_id=account_id, user_id=user_id)
    await audit(
        services,
        auth,
        action="service-account.web-access.removed",
        correlation=correlation_id(request),
        object_type="service_account",
        object_uid=account_id,
        details={"email": user.email},
    )
    await services.mail.enqueue_sessions_closed(user.email, 1)
    await notify_linked_readers(
        services,
        account_id,
        change="se quitó el acceso web de una persona vinculada",
        actor=auth.principal.name,
    )
    return MessageView(message=f"Se quitó el acceso web de {user.email}.")
