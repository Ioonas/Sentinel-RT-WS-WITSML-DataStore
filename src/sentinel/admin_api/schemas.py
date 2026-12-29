"""Contratos Pydantic de la API administrativa (OpenAPI)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from sentinel.identity_access.domain import HumanRole, ServiceRole, WitsmlAction


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GrantIn(StrictModel):
    object_type: str = Field(pattern=r"^(well|wellbore|log|mudLog|trajectory|\*)$")
    action: WitsmlAction
    uid_well: str | None = None


class GrantView(BaseModel):
    object_type: str
    action: str
    uid_well: str | None = None


class UserView(BaseModel):
    id: str
    email: str
    display_name: str
    role: str
    permissions: list[str]
    enabled: bool
    must_change_password: bool
    created_at: datetime | None = None
    last_login_at: datetime | None = None


class LinkedAccountView(BaseModel):
    """Datos de la cuenta de servicio vinculada, para que su persona los revise."""

    name: str
    role: str
    enabled: bool
    archived: bool
    grants: list[GrantView]
    # Pozos que la cuenta creó; ``None`` significa todos (no es el caso de un vínculo).
    well_scope: list[str] | None = None
    last_used_at: datetime | None = None


class SessionView(BaseModel):
    user: UserView
    expires_at: datetime | None = None
    # Solo para acceso web vinculado: cuenta de servicio cuyos datos se ven.
    linked_service_account: str | None = None
    linked_account: LinkedAccountView | None = None
    # Según el rol: una persona con rol de lector vinculado se restringe aunque su cuenta
    # de servicio no se encuentre (falla cerrada).
    is_linked: bool = False
    # Permisos efectivos de la sesión (el superadministrador los tiene todos).
    permissions: list[str] = []
    is_superadmin: bool = False


class LoginRequest(StrictModel):
    email: str = Field(min_length=3, max_length=255)
    password: str = Field(min_length=1, max_length=1024)


class SetupStatusView(BaseModel):
    setup_completed: bool


class SetupMailCheckView(BaseModel):
    ready: bool
    message: str | None = None


class ReauthRequest(StrictModel):
    password: str = Field(min_length=1, max_length=1024)


class ServiceAccountDeletionImpactView(BaseModel):
    name: str
    owned_objects: int
    linked_users: list[str]


class ServiceAccountDeletedView(BaseModel):
    name: str
    released_objects: int


class LimitsUpdateRequest(StrictModel):
    max_data_nodes: int = Field(ge=1, le=2_147_483_647)
    max_data_points: int = Field(ge=1, le=2_147_483_647)
    growing_timeout_seconds: int = Field(ge=1, le=2_147_483_647)
    change_detection_seconds: int = Field(ge=1, le=2_147_483_647)
    max_request_latest_values: int = Field(ge=1, le=2_147_483_647)


class MailUpdateRequest(StrictModel):
    # Vacío: el worker usa el remitente de entorno (SENTINEL_SMTP_FROM).
    mail_from: str = Field(default="", max_length=255)
    mail_max_attempts: int = Field(ge=1, le=50)
    mail_backoff_base_seconds: int = Field(ge=1, le=3600)


class ServiceInfoUpdateRequest(StrictModel):
    name: str = Field(min_length=3, max_length=255)
    description: str = Field(min_length=1, max_length=512)


class SetupRequest(StrictModel):
    contact_email: str = Field(min_length=3, max_length=255)
    contact_phone: str = Field(min_length=6, max_length=32)
    admin_email: str = Field(min_length=3, max_length=255)
    admin_name: str = Field(min_length=1, max_length=255)
    admin_password: str = Field(min_length=15, max_length=1024)
    server_name: str | None = Field(default=None, min_length=3, max_length=255)
    server_description: str | None = Field(default=None, min_length=1, max_length=512)


class ContactUpdateRequest(StrictModel):
    contact_email: str = Field(min_length=3, max_length=255)
    contact_phone: str = Field(min_length=6, max_length=32)


class ServerConfigView(BaseModel):
    contact_name: str
    contact_email: str
    contact_phone: str
    description: str
    product_name: str
    vendor: str
    version: str
    schema_version: str
    api_version: str
    setup_completed: bool
    max_data_nodes: int
    max_data_points: int
    growing_timeout_seconds: int
    change_detection_seconds: int
    max_request_latest_values: int
    cascaded_delete: bool
    support_uom_conversion: bool
    mail_from: str = ""
    mail_max_attempts: int = 5
    mail_backoff_base_seconds: int = 30
    updated_at: datetime | None = None
    updated_by: str | None = None


class ServiceRestartRequest(StrictModel):
    # witsml, admin, mail-worker o all. Cada servicio se reinicia por separado.
    service: Literal["witsml", "admin", "mail-worker", "all"] = "all"


class ServiceResourcesView(BaseModel):
    """Consumo que el proceso midió de sí mismo en su último heartbeat."""

    available: bool
    supervised: bool
    cpu_percent: float | None = None  # % de la capacidad total del equipo
    rss_bytes: int | None = None
    threads: int | None = None
    handles: int | None = None
    hostname: str | None = None
    # [época unix en segundos, cpu %, memoria en bytes], de la más antigua a la reciente.
    history: list[list[float]] = Field(default_factory=list)


class HostResourcesView(BaseModel):
    hostname: str
    cpu_percent: float
    cpu_count: int
    memory_total: int
    memory_used: int
    disk_path: str
    disk_total: int
    disk_used: int
    sampled_at: datetime | None = None
    services: list[str]


class DatabaseResourcesView(BaseModel):
    size_bytes: int
    connections: int
    max_connections: int
    sampled_at: datetime


class ServiceStatusView(BaseModel):
    name: str
    state: str
    pid: int | None = None
    in_flight: int
    started_at: datetime | None = None
    heartbeat_at: datetime | None = None
    stale: bool
    requested_generation: int
    requested_at: datetime | None = None
    requested_by: str | None = None
    last_error: str | None = None
    resources: ServiceResourcesView | None = None


class ServerResourcesView(BaseModel):
    services: list[ServiceStatusView]
    hosts: list[HostResourcesView]
    database: DatabaseResourcesView | None = None


class ServiceAccountCreate(StrictModel):
    name: str = Field(min_length=3, max_length=64)
    role: ServiceRole
    grants: list[GrantIn] = Field(min_length=1)
    well_scope: list[str] | None = None
    # Se puede cambiar después con PATCH.
    can_cascade_delete: bool = False
    # Cuenta a la que sustituye; la anterior sigue activa durante el periodo indicado.
    replaces_account_id: str | None = None
    replacement_grace_days: int = Field(default=7, ge=0, le=90)
    # Opcional: si se omite, el servidor genera la credencial y la muestra una vez.
    # Las reglas de forma y longitud se validan en el núcleo.
    credential: str | None = Field(default=None, max_length=128)


class RotateCredentialRequest(StrictModel):
    # Opcional: si se omite, el servidor genera la credencial nueva.
    credential: str | None = Field(default=None, max_length=128)


class ServiceAccountUpdate(StrictModel):
    enabled: bool | None = None
    role: ServiceRole | None = None
    grants: list[GrantIn] | None = None
    well_scope: list[str] | None = None
    # None = sin cambios. Al pasar a reader se retira aunque no se indique.
    can_cascade_delete: bool | None = None


class ServiceAccountView(BaseModel):
    id: str
    name: str
    role: str
    enabled: bool
    grants: list[GrantView]
    well_scope: list[str] | None
    created_at: datetime | None = None
    last_used_at: datetime | None = None
    rotated_at: datetime | None = None
    can_cascade_delete: bool = False
    replaced_by_id: str | None = None
    replacement_expires_at: datetime | None = None
    archived_at: datetime | None = None
    purge_at: datetime | None = None


class CredentialView(BaseModel):
    # None cuando la credencial la definió el administrador: no se devuelve nunca.
    secret: str | None = None
    message: str = "El secreto se muestra una sola vez."


class ServiceAccountCreatedView(BaseModel):
    account: ServiceAccountView
    credential: CredentialView


class InvitationCreate(StrictModel):
    email: str = Field(min_length=3, max_length=255)
    role: HumanRole
    permissions: list[str] | None = None


class InvitationView(BaseModel):
    id: str
    email: str
    role: str
    expires_at: datetime
    token: str | None = None


class WebAccessInviteRequest(StrictModel):
    email: str = Field(min_length=3, max_length=255)


class WebAccessUserView(BaseModel):
    id: str
    email: str
    display_name: str
    enabled: bool


class WebAccessInvitationView(BaseModel):
    id: str
    email: str
    created_at: datetime | None = None
    expires_at: datetime


class WebAccessListView(BaseModel):
    users: list[WebAccessUserView]
    invitations: list[WebAccessInvitationView]


class InvitationSummaryView(BaseModel):
    id: str
    email: str
    role: str
    created_by: str
    created_at: datetime | None
    expires_at: datetime


class InvitationPreviewRequest(StrictModel):
    token: str = Field(min_length=10, max_length=512)


class InvitationPreviewView(BaseModel):
    email: str
    role: str
    expires_at: datetime
    invited_by: str | None = None
    # Solo acceso web vinculado: cuenta de servicio cuyos datos verá.
    linked_service_account: str | None = None


class AcceptInvitationRequest(StrictModel):
    token: str = Field(min_length=10, max_length=512)
    password: str = Field(min_length=15, max_length=1024)
    display_name: str | None = Field(default=None, max_length=255)


class AdminUserUpdate(StrictModel):
    enabled: bool | None = None
    role: HumanRole | None = None
    permissions: list[str] | None = None
    display_name: str | None = Field(default=None, max_length=255)


class RecoveryRequest(StrictModel):
    email: str = Field(min_length=3, max_length=255)


class ResetPasswordRequest(StrictModel):
    token: str = Field(min_length=10, max_length=512)
    new_password: str = Field(min_length=15, max_length=1024)


class PasswordChangeRequest(StrictModel):
    current_password: str = Field(min_length=1, max_length=1024)
    new_password: str = Field(min_length=15, max_length=1024)


class RoleView(BaseModel):
    name: str
    permissions: list[str]


class PermissionView(BaseModel):
    name: str


class AccessView(BaseModel):
    identity: str
    kind: str
    role: str
    permissions: list[str]
    grants: list[GrantView]
    # Vista resumida: ``identity`` de una persona es su nombre, no su correo.
    summary: bool = False


class ObjectView(BaseModel):
    object_type: str
    uid: str
    uid_well: str | None
    uid_wellbore: str | None
    name: str | None
    created_at: datetime
    changed_at: datetime
    growing: bool
    owner_id: str | None = None


class ObjectCreateRequest(StrictModel):
    uid: str | None = Field(default=None, min_length=1, max_length=64)
    uid_well: str | None = Field(default=None, min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=64)
    # Cuenta de servicio que será dueña del objeto creado.
    owner_id: str = Field(min_length=1, max_length=64)
    # Datos WITSML opcionales (nombre del elemento → valor). La validación XSD decide.
    details: dict[str, str] = Field(default_factory=dict, max_length=12)

    @field_validator("details")
    @classmethod
    def _details_are_short(cls, value: dict[str, str]) -> dict[str, str]:
        for key, item in value.items():
            if len(key) > 32 or len(item) > 64:
                raise ValueError("Cada dato opcional admite hasta 64 caracteres.")
        return value


class ObjectScopedCreateRequest(StrictModel):
    # La cuenta vinculada es dueña del objeto: el dueño no viaja en la petición.
    uid: str | None = Field(default=None, min_length=1, max_length=64)
    uid_well: str | None = Field(default=None, min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=64)
    details: dict[str, str] = Field(default_factory=dict, max_length=12)
    reason: str = Field(min_length=5, max_length=500)

    @field_validator("details")
    @classmethod
    def _details_are_short(cls, value: dict[str, str]) -> dict[str, str]:
        for key, item in value.items():
            if len(key) > 32 or len(item) > 64:
                raise ValueError("Cada dato opcional admite hasta 64 caracteres.")
        return value


class ObjectRefView(BaseModel):
    uid: str
    name: str | None


class CurveView(BaseModel):
    mnemonic: str
    unit: str | None
    is_index: bool
    description: str | None


class ObjectOverviewView(BaseModel):
    object: ObjectView
    well: ObjectRefView | None
    wellbore: ObjectRefView | None
    children: list[ObjectView]
    children_truncated: bool
    facts: dict[str, str]
    # Campos editables presentes en el XML; el valor puede ser "" (campo vacío).
    editable: dict[str, str] = Field(default_factory=dict)
    curves: list[CurveView]


class ObjectOwnerView(BaseModel):
    id: str
    name: str
    enabled: bool


class ObjectOwnerRequest(StrictModel):
    uid: str = Field(min_length=1, max_length=64)
    uid_well: str | None = Field(default=None, min_length=1, max_length=64)
    uid_wellbore: str | None = Field(default=None, min_length=1, max_length=64)
    owner_id: str = Field(min_length=1, max_length=64)
    # Cuenta dueña actual ("none" si no tiene). Distingue objetos con el mismo uid.
    current_owner: str | None = Field(default=None, min_length=1, max_length=64)


class ObjectEditRequest(StrictModel):
    # Todo cambio pide motivo; los campos sensibles además piden reautenticación reciente.
    changes: dict[str, str] = Field(min_length=1, max_length=8)
    reason: str = Field(min_length=5, max_length=500)


class ObjectDeleteRequest(StrictModel):
    reason: str = Field(min_length=5, max_length=500)
    confirmation: str = Field(min_length=1, max_length=128)


class AuditEventView(BaseModel):
    id: int
    occurred_at: datetime
    actor_id: str | None
    actor_name: str
    channel: str
    action: str
    object_type: str | None
    object_uid: str | None
    result: str
    correlation_id: str
    duration_ms: int | None
    details: dict


class AuditPage(BaseModel):
    items: list[AuditEventView]
    next_cursor: int | None


class AuditActorView(BaseModel):
    actor_name: str
    channels: list[str]
    events: int
    last_event_at: datetime


class AuditActionView(BaseModel):
    action: str
    events: int


class MailOutboxView(BaseModel):
    # Sin cuerpo: las invitaciones y recuperaciones llevan tokens.
    id: str
    kind: str
    recipient: str
    subject: str
    status: str
    attempts: int
    next_attempt_at: datetime | None
    last_error: str | None
    created_at: datetime | None


class MailOutboxPage(BaseModel):
    items: list[MailOutboxView]
    next_cursor: datetime | None


class HealthView(BaseModel):
    status: str


class DependencyHealthView(BaseModel):
    status: str
    dependencies: dict[str, dict]


class ProfileSessionView(BaseModel):
    reference: str
    created_at: datetime
    authenticated_at: datetime
    expires_at: datetime
    current: bool


class MessageView(BaseModel):
    message: str
