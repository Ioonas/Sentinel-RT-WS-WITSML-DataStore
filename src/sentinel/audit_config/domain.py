"""Configuración del servidor, capacidades publicadas y auditoría."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from enum import StrEnum
from typing import Any

# Máximo de Integer en PostgreSQL: en la práctica, sin límite operativo.
UNLIMITED_DATA = 2_147_483_647


class AuditResult(StrEnum):
    SUCCESS = "success"
    DENIED = "denied"
    ERROR = "error"


class AuditChannel(StrEnum):
    WMLS = "wmls"
    ADMIN = "admin"
    SYSTEM = "system"
    MAIL = "mail"


#: Tipo de identidad que actúa en cada canal. Solo las personas entran al panel,
#: solo las cuentas de servicio usan la API WITSML y los procesos internos
#: (retención, correo) registran como sistema. Por eso el canal identifica el tipo
#: sin consultar las tablas de identidades, que pueden haber borrado al actor.
IDENTITY_KIND_CHANNELS: dict[str, tuple[str, ...]] = {
    "human": (AuditChannel.ADMIN.value,),
    "service": (AuditChannel.WMLS.value,),
    "system": (AuditChannel.SYSTEM.value, AuditChannel.MAIL.value),
}


@dataclass
class ServerConfig:
    """Única fuente de verdad de la metadata de ``capServer`` (DRY, §6)."""

    contact_name: str = "Sentinel RT&WS WITSML DataStore"
    contact_email: str = ""
    contact_phone: str = ""
    description: str = "Sentinel RT&WS WITSML DataStore 1.4.1.1"
    product_name: str = "Sentinel RT&WS WITSML DataStore"
    vendor: str = "Sentinel Real Time & Web Services"
    version: str = "1.0.3"
    schema_version: str = "1.4.1.1"
    api_version: str = "1.4.1"
    setup_completed: bool = False
    # Referencia aprobada en D-17 del expediente (§ Valores de GetCap).
    max_data_nodes: int = UNLIMITED_DATA
    max_data_points: int = UNLIMITED_DATA
    growing_timeout_seconds: int = 3_600
    change_detection_seconds: int = 60
    max_request_latest_values: int = 500
    cascaded_delete: bool = True
    support_uom_conversion: bool = False
    # Correo: remitente vacío = el de entorno (SENTINEL_SMTP_FROM).
    mail_from: str = ""
    mail_max_attempts: int = 5
    mail_backoff_base_seconds: int = 30
    updated_at: datetime | None = None
    updated_by: str | None = None


SERVICE_WITSML = "witsml"
SERVICE_ADMIN = "admin"
SERVICE_MAIL_WORKER = "mail-worker"
#: Nombre legible de los procesos internos que registran en el canal Sistema.
SYSTEM_SERVICE_RETENTION = "Retención de cuentas archivadas"
SYSTEM_SERVICE_MAIL = "Servicio de correo"
SERVICE_NAMES: tuple[str, ...] = (SERVICE_WITSML, SERVICE_ADMIN, SERVICE_MAIL_WORKER)


@dataclass
class ServiceRecord:
    """Estado de un proceso del servidor: lo reporta el propio proceso (heartbeat)."""

    name: str
    requested_generation: int = 0
    requested_at: datetime | None = None
    requested_by: str | None = None
    pid: int | None = None
    # running | draining | restarting | stopped (vacío si nunca reportó)
    state: str = "stopped"
    in_flight: int = 0
    started_at: datetime | None = None
    heartbeat_at: datetime | None = None
    last_error: str | None = None
    # Consumo medido por el propio proceso (ver sentinel.bootstrap.metrics).
    metrics: dict[str, Any] | None = None


@dataclass
class AuditEvent:
    actor_id: str | None
    actor_name: str
    channel: AuditChannel
    action: str
    result: AuditResult
    correlation_id: str
    occurred_at: datetime
    object_type: str | None = None
    object_uid: str | None = None
    duration_ms: int | None = None
    details: dict[str, object] = field(default_factory=dict)
    id: int | None = None


@dataclass(frozen=True)
class AuditActorSummary:
    """Actor que aparece en la auditoría, para elegir de quién exportar."""

    actor_name: str
    channels: tuple[str, ...]
    events: int
    last_event_at: datetime


@dataclass
class MailJob:
    id: str
    kind: str
    recipient: str
    subject: str
    body: str
    status: str = "pending"
    attempts: int = 0
    next_attempt_at: datetime | None = None
    last_error: str | None = None
    created_at: datetime | None = None
    locked_until: datetime | None = None


class MailKind(StrEnum):
    INVITATION = "invitation"
    RECOVERY = "recovery"
    SESSIONS_CLOSED = "sessions_closed"
    ACCOUNT_DELETED = "account_deleted"
    CREDENTIAL_ROTATED = "credential_rotated"
    SERVICE_ACCOUNT_CHANGED = "service_account_changed"
