"""Casos de uso de configuración, auditoría y correo.

``ConfigService`` es la única fuente de la metadata de producto: setup,
administración y ``WMLS_GetCap`` leen de aquí (DRY, §6).
"""

from __future__ import annotations

import asyncio
import re
from collections.abc import Awaitable, Callable
from dataclasses import replace
from datetime import datetime, timedelta
from typing import Any

from sentinel.audit_config.domain import (
    SERVICE_NAMES,
    UNLIMITED_DATA,
    AuditActorSummary,
    AuditChannel,
    AuditEvent,
    AuditResult,
    MailJob,
    MailKind,
    ServerConfig,
    ServiceRecord,
)
from sentinel.audit_config.ports import (
    AuditRepositoryPort,
    MailOutboxPort,
    ServerConfigRepositoryPort,
    ServiceControlPort,
)
from sentinel.identity_access.domain import HumanRole
from sentinel.identity_access.service import IdentityService
from sentinel.shared.clock import Clock
from sentinel.shared.errors import ConflictError, NotFoundError, ValidationError
from sentinel.shared.ids import IdGenerator

_EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_PHONE = re.compile(r"^[+()0-9.\-\s]{6,32}$")


class ServiceControlService:
    """Estado de los procesos del servidor y reinicios solicitados desde el panel."""

    # Un proceso sin heartbeat en este intervalo se muestra como sin respuesta.
    STALE_AFTER_SECONDS = 30

    def __init__(self, repository: ServiceControlPort, clock: Clock) -> None:
        self._repo = repository
        self._clock = clock

    async def list_services(self) -> list[ServiceRecord]:
        return await self._repo.list_services()

    async def get_record(self, name: str) -> ServiceRecord | None:
        return await self._repo.get_service(name)

    async def request_restart(self, names: list[str], *, actor: str) -> list[ServiceRecord]:
        unknown = [name for name in names if name not in SERVICE_NAMES]
        if unknown:
            raise ValidationError("Servicio desconocido: " + ", ".join(unknown))
        return await self._repo.request_restart(names, actor, self._clock.now())

    async def heartbeat(
        self,
        name: str,
        *,
        pid: int,
        state: str,
        in_flight: int,
        started_at: datetime | None,
        last_error: str | None = None,
        metrics: dict[str, Any] | None = None,
    ) -> None:
        await self._repo.heartbeat(
            name,
            pid=pid,
            state=state,
            in_flight=in_flight,
            started_at=started_at,
            now=self._clock.now(),
            last_error=last_error,
            metrics=metrics,
        )

    def is_stale(self, record: ServiceRecord) -> bool:
        if record.heartbeat_at is None:
            return True
        age = self._clock.now() - record.heartbeat_at
        return age.total_seconds() > self.STALE_AFTER_SECONDS


class ConfigService:
    def __init__(self, repository: ServerConfigRepositoryPort, clock: Clock) -> None:
        self._repo = repository
        self._clock = clock

    async def get(self) -> ServerConfig:
        config = await self._repo.get()
        if config is None:
            config = ServerConfig()
            await self._repo.save(config)
        return config

    async def update_contact(
        self, *, email: str, phone: str, actor: str
    ) -> ServerConfig:
        self.validate_contact(email, phone)
        config = await self.get()
        config.contact_email = email.strip()
        config.contact_phone = phone.strip()
        config.updated_at = self._clock.now()
        config.updated_by = actor
        await self._repo.save(config)
        return config

    async def update_service_info(self, *, name: str, description: str, actor: str) -> ServerConfig:
        self.validate_service_info(name, description)
        config = await self.get()
        config.contact_name = name.strip()
        config.description = description.strip()
        config.updated_at = self._clock.now()
        config.updated_by = actor
        await self._repo.save(config)
        return config

    async def update_limits(
        self,
        *,
        max_data_nodes: int,
        max_data_points: int,
        growing_timeout_seconds: int,
        change_detection_seconds: int,
        max_request_latest_values: int,
        actor: str,
    ) -> ServerConfig:
        values = {
            "maxDataNodes": max_data_nodes,
            "maxDataPoints": max_data_points,
            "growingTimeoutSeconds": growing_timeout_seconds,
            "changeDetectionSeconds": change_detection_seconds,
            "maxRequestLatestValues": max_request_latest_values,
        }
        self.validate_limits(values)
        config = await self.get()
        config.max_data_nodes = max_data_nodes
        config.max_data_points = max_data_points
        config.growing_timeout_seconds = growing_timeout_seconds
        config.change_detection_seconds = change_detection_seconds
        config.max_request_latest_values = max_request_latest_values
        config.updated_at = self._clock.now()
        config.updated_by = actor
        await self._repo.save(config)
        return config

    async def update_mail(
        self,
        *,
        mail_from: str,
        max_attempts: int,
        backoff_base_seconds: int,
        actor: str,
    ) -> ServerConfig:
        sender = mail_from.strip()
        if sender and not _EMAIL.match(sender):
            raise ValidationError("El remitente debe ser un correo válido o quedar vacío.")
        if not 1 <= max_attempts <= 50:
            raise ValidationError("Los intentos máximos deben estar entre 1 y 50.")
        if not 1 <= backoff_base_seconds <= 3600:
            raise ValidationError("La base de reintento debe estar entre 1 y 3600 segundos.")
        config = await self.get()
        config.mail_from = sender
        config.mail_max_attempts = max_attempts
        config.mail_backoff_base_seconds = backoff_base_seconds
        config.updated_at = self._clock.now()
        config.updated_by = actor
        await self._repo.save(config)
        return config

    @staticmethod
    def validate_limits(values: dict[str, int]) -> None:
        for name, value in values.items():
            if not 1 <= value <= UNLIMITED_DATA:
                raise ValidationError(
                    f"{name} debe estar entre 1 y {UNLIMITED_DATA:,}."
                )

    @staticmethod
    def validate_service_info(name: str, description: str) -> None:
        if not name or not name.strip():
            raise ValidationError("El nombre del servicio es obligatorio.")
        if not description or not description.strip():
            raise ValidationError("La descripción del servicio es obligatoria.")

    async def complete_setup(
        self,
        *,
        email: str,
        phone: str,
        actor: str,
        name: str | None = None,
        description: str | None = None,
    ) -> ServerConfig:
        config = await self.get()
        if config.setup_completed:
            raise ConflictError("La configuración inicial ya fue completada.")
        self.validate_contact(email, phone)
        if name is not None:
            config.contact_name = name.strip()
        if description is not None:
            config.description = description.strip()
        config.contact_email = email.strip()
        config.contact_phone = phone.strip()
        config.setup_completed = True
        config.updated_at = self._clock.now()
        config.updated_by = actor
        await self._repo.save(config)
        return config

    @staticmethod
    def validate_contact(email: str, phone: str) -> None:
        if not email or not _EMAIL.match(email.strip()):
            raise ValidationError("El correo de contacto no es válido.")
        if not phone or not _PHONE.match(phone.strip()):
            raise ValidationError("El teléfono de contacto no es válido.")


class AuditService:
    def __init__(
        self,
        repository: AuditRepositoryPort,
        clock: Clock,
    ) -> None:
        self._repo = repository
        self._clock = clock

    async def record(
        self,
        *,
        actor_id: str | None,
        actor_name: str,
        channel: AuditChannel,
        action: str,
        result: AuditResult = AuditResult.SUCCESS,
        correlation_id: str,
        object_type: str | None = None,
        object_uid: str | None = None,
        duration_ms: int | None = None,
        details: dict[str, object] | None = None,
    ) -> None:
        await self._repo.add(
            AuditEvent(
                actor_id=actor_id,
                actor_name=actor_name,
                channel=channel,
                action=action,
                result=result,
                correlation_id=correlation_id,
                occurred_at=self._clock.now(),
                object_type=object_type,
                object_uid=object_uid,
                duration_ms=duration_ms,
                details=_redact(details or {}),
            )
        )

    async def search(self, **kwargs) -> tuple[list[AuditEvent], int | None]:
        return await self._repo.search(**kwargs)

    async def actors(self, limit: int = 500) -> list[AuditActorSummary]:
        return await self._repo.actors(limit=limit)

    async def actions(self, limit: int = 500) -> list[tuple[str, int]]:
        return await self._repo.actions(limit=limit)

    async def collect(
        self, *, max_events: int, page_size: int = 500, **filters
    ) -> tuple[list[AuditEvent], bool]:
        """Eventos que cumplen los filtros, en orden cronológico, hasta ``max_events``.

        Devuelve también si quedaron eventos fuera por el límite.
        """
        collected: list[AuditEvent] = []
        cursor: int | None = None
        while True:
            remaining = max_events - len(collected)
            batch, cursor = await self._repo.search(
                limit=min(page_size, remaining + 1), cursor=cursor, **filters
            )
            collected.extend(batch)
            if len(collected) > max_events:
                return list(reversed(collected[:max_events])), True
            if cursor is None:
                return list(reversed(collected)), False


class SetupService:
    """Primer arranque: contacto público + primer superadministrador.

    No usa credenciales predeterminadas (§4) y es idempotente solo en el
    sentido de que rechaza una segunda ejecución.
    """

    def __init__(
        self,
        config: ConfigService,
        identities: IdentityService,
        audit: AuditService,
        clock: Clock,
        smtp_check: Callable[[], None] = lambda: None,
    ) -> None:
        self._config = config
        self._identities = identities
        self._audit = audit
        self._clock = clock
        # Comprueba SMTP antes de completar el setup: el correo es obligatorio.
        self._smtp_check = smtp_check

    async def status(self) -> bool:
        config = await self._config.get()
        return config.setup_completed

    async def check_mail(self) -> str | None:
        """Comprueba SMTP antes del primer arranque. Devuelve None si funciona o el motivo.

        Solo está disponible mientras el setup no se ha completado; después, el estado
        del correo se consulta en el panel con sesión.
        """
        if await self.status():
            raise ConflictError("La configuración inicial ya fue completada.")
        try:
            await asyncio.to_thread(self._smtp_check)
        except ValidationError as exc:
            return str(exc)
        return None

    async def run(
        self,
        *,
        contact_email: str,
        contact_phone: str,
        admin_email: str,
        admin_name: str,
        admin_password: str,
        correlation_id: str,
        server_name: str | None = None,
        server_description: str | None = None,
    ) -> None:
        if await self.status():
            raise ConflictError("La configuración inicial ya fue completada.")
        ConfigService.validate_contact(contact_email, contact_phone)
        if server_name is not None or server_description is not None:
            ConfigService.validate_service_info(
                server_name or "Sentinel RT&WS WITSML DataStore",
                server_description or "Sentinel RT&WS WITSML DataStore 1.4.1.1",
            )
        self._smtp_check()
        user = await self._identities.create_admin_user(
            email=admin_email,
            display_name=admin_name,
            role=HumanRole.SUPERADMIN,
            password=admin_password,
        )
        await self._config.complete_setup(
            email=contact_email,
            phone=contact_phone,
            actor=user.email,
            name=server_name,
            description=server_description,
        )
        await self._audit.record(
            actor_id=user.id,
            actor_name=user.email,
            channel=AuditChannel.ADMIN,
            action="setup.completed",
            correlation_id=correlation_id,
            details={"contact_email": contact_email, "admin_email": admin_email},
        )


# Deben coincidir con identity_access (INVITATION_TTL y PASSWORD_RESET_TTL);
# tests/test_redaccion_correos.py lo verifica.
INVITATION_VALID_FOR = timedelta(hours=72)
PASSWORD_RESET_VALID_FOR = timedelta(hours=1)


def _valid_for_text(delta: timedelta) -> str:
    hours = int(delta.total_seconds() // 3600)
    return "1 hora" if hours == 1 else f"{hours} horas"


class MailService:
    """Encola correo en PostgreSQL; el worker SMTP lo envía fuera de la solicitud."""

    def __init__(
        self,
        outbox: MailOutboxPort,
        clock: Clock,
        ids: IdGenerator,
        admin_base_url: str,
    ) -> None:
        self._outbox = outbox
        self._clock = clock
        self._ids = ids
        # Las ligas de correo abren páginas del frontend de administración, no de la API.
        self._base = admin_base_url.strip().rstrip("/")

    def require_public_origin(self) -> None:
        """Falla antes de crear nada si el correo no podría llevar un enlace que abra."""
        if not self._base.startswith(("http://", "https://")):
            raise ValidationError(
                "No se puede enviar el correo: falta la dirección pública del panel "
                "(SENTINEL_ADMIN_ORIGIN debe ser una URL completa, por ejemplo https://panel.ejemplo.mx)."
            )

    def _link(self, path: str, token: str) -> str:
        """Enlace absoluto para el correo."""
        self.require_public_origin()
        return f"{self._base}{path}?token={token}"

    async def enqueue_invitation(self, recipient: str, token: str) -> None:
        link = self._link("/admin/accept-invitation", token)
        await self._outbox.enqueue(
            MailJob(
                id=self._ids.new_uid(),
                kind=MailKind.INVITATION.value,
                recipient=recipient,
                subject="Su invitación a Sentinel RT&WS WITSML DataStore",
                body=(
                    "Hola,\n\n"
                    "La invitamos a usar Sentinel RT&WS WITSML DataStore, el panel donde se "
                    "administran los pozos y registros de WITSML.\n\n"
                    "Para activar su acceso, abra este enlace y elija su nombre y su contraseña:\n"
                    f"{link}\n\n"
                    "El enlace solo sirve una vez y "
                    f"vence en {_valid_for_text(INVITATION_VALID_FOR)}. "
                    "Si ya venció, pida a quien lo invitó que le envíe uno nuevo.\n\n"
                    "Si no esperaba esta invitación, puede ignorar este mensaje: sin el enlace "
                    "nadie tendrá acceso a su cuenta. Le pedimos no compartirlo con nadie.\n\n"
                    "Gracias,\n"
                    "Equipo de Sentinel RT&WS WITSML DataStore"
                ),
                created_at=self._clock.now(),
            )
        )

    async def enqueue_sessions_closed(self, recipient: str, closed: int) -> None:
        await self._outbox.enqueue(
            MailJob(
                id=self._ids.new_uid(),
                kind=MailKind.SESSIONS_CLOSED.value,
                recipient=recipient,
                subject="Sesiones cerradas - Sentinel RT&WS WITSML DataStore",
                body=(
                    (
                        f"Se cerró {closed} sesión de su cuenta de administración."
                        if closed == 1
                        else f"Se cerraron {closed} sesiones de su cuenta de administración."
                    )
                    + "\n\n"
                    "Para volver a entrar, inicie sesión de nuevo.\n\n"
                    "Si no reconoce esta acción, cambie su contraseña de inmediato "
                    "y avise a un superadministrador."
                ),
                created_at=self._clock.now(),
            )
        )

    async def enqueue_account_deleted(self, recipient: str) -> None:
        await self._outbox.enqueue(
            MailJob(
                id=self._ids.new_uid(),
                kind=MailKind.ACCOUNT_DELETED.value,
                recipient=recipient,
                subject="Cuenta eliminada - Sentinel RT&WS WITSML DataStore",
                body=(
                    "Su cuenta de administración de Sentinel RT&WS WITSML DataStore "
                    "fue eliminada y sus sesiones se cerraron.\n\n"
                    "Ya no podrá iniciar sesión. Si cree que se trata de un error, "
                    "comuníquese con un superadministrador."
                ),
                created_at=self._clock.now(),
            )
        )

    async def enqueue_credential_rotated(
        self, recipient: str, account_name: str, *, generated: bool
    ) -> None:
        """Avisa a una persona vinculada de que la credencial de su cuenta cambió.

        El mensaje nunca incluye la credencial: si la necesita, la pide al administrador.
        """
        origin = (
            "Se generó una credencial nueva."
            if generated
            else "El administrador definió una credencial nueva."
        )
        await self._outbox.enqueue(
            MailJob(
                id=self._ids.new_uid(),
                kind=MailKind.CREDENTIAL_ROTATED.value,
                recipient=recipient,
                subject=(
                    f"Credencial cambiada en la cuenta {account_name} - "
                    "Sentinel RT&WS WITSML DataStore"
                ),
                body=(
                    f"La credencial de la cuenta de servicio «{account_name}», a la que está "
                    "vinculada su cuenta de administración, cambió.\n\n"
                    f"{origin} Por seguridad, este mensaje no incluye la credencial: "
                    "si la necesita para seguir operando, solicítela a un superadministrador "
                    "por un canal seguro.\n\n"
                    "Si no reconoce este cambio, avise de inmediato a un superadministrador."
                ),
                created_at=self._clock.now(),
            )
        )

    async def enqueue_service_account_changed(
        self,
        recipient: str,
        account_name: str,
        *,
        change: str,
        actor: str,
        reason: str | None,
    ) -> None:
        """Avisa a una persona vinculada de un cambio en su cuenta de servicio.

        Describe qué cambió, quién lo hizo y el motivo. Nunca incluye credenciales ni
        valores de los campos: solo los nombres de lo que cambió.
        """
        lines = [
            f"Hubo un cambio en la cuenta de servicio «{account_name}», a la que está "
            "vinculada su cuenta de administración.",
            "",
            f"Qué cambió: {change}.",
            f"Lo hizo: {actor}.",
        ]
        if reason:
            lines.append(f"Motivo: {reason}")
        lines += [
            "",
            "Si no reconoce este cambio, avise de inmediato a un superadministrador.",
        ]
        await self._outbox.enqueue(
            MailJob(
                id=self._ids.new_uid(),
                kind=MailKind.SERVICE_ACCOUNT_CHANGED.value,
                recipient=recipient,
                subject=(
                    f"Cambio en la cuenta {account_name} - Sentinel RT&WS WITSML DataStore"
                ),
                body="\n".join(lines),
                created_at=self._clock.now(),
            )
        )

    async def list_jobs(
        self,
        *,
        status: str | None,
        kind: str | None,
        before: datetime | None,
        limit: int,
    ) -> list[MailJob]:
        # El cuerpo no se devuelve: las invitaciones y recuperaciones llevan tokens.
        return await self._outbox.list_jobs(
            status=status, kind=kind, before=before, limit=limit
        )

    async def retry_job(self, job_id: str) -> MailJob:
        job = await self._outbox.get_job(job_id)
        if job is None:
            raise NotFoundError("Correo no encontrado.")
        if job.status in ("sending", "sent"):
            raise ConflictError("Solo se puede reintentar un correo pendiente o fallido.")
        if not await self._outbox.retry_job(job_id, self._clock.now()):
            raise ConflictError("El correo cambió de estado; vuelva a consultarlo.")
        refreshed = await self._outbox.get_job(job_id)
        assert refreshed is not None
        return refreshed

    async def enqueue_recovery(self, recipient: str, token: str) -> None:
        link = self._link("/admin/reset-password", token)
        await self._outbox.enqueue(
            MailJob(
                id=self._ids.new_uid(),
                kind=MailKind.RECOVERY.value,
                recipient=recipient,
                subject="Recuperación de acceso - Sentinel RT&WS WITSML DataStore",
                body=(
                    "Se solicitó restablecer la contraseña de su cuenta de administración. "
                    "Puede haberla pedido usted o un superadministrador.\n\n"
                    "Para elegir una contraseña nueva, use este enlace:\n"
                    f"{link}\n\n"
                    "El enlace es de un solo uso y "
                    f"vence en {_valid_for_text(PASSWORD_RESET_VALID_FOR)}.\n\n"
                    "Si no pidió este cambio, ignore este mensaje: su contraseña no cambia "
                    "mientras no use el enlace. "
                    "Si le preocupa su cuenta, avise a un superadministrador."
                ),
                created_at=self._clock.now(),
            )
        )


def _redact(details: dict[str, object]) -> dict[str, object]:
    """Elimina cualquier clave sensible antes de persistir auditoría (§8)."""
    forbidden = {
        "password",
        "secret",
        "token",
        "authorization",
        "credential",
        "cookie",
        "xml",
        "xmlin",
        "xmlout",
    }
    return {
        key: value
        for key, value in details.items()
        if key.lower() not in forbidden and "password" not in key.lower()
    }


def config_with(config: ServerConfig, **changes: object) -> ServerConfig:
    return replace(config, **changes)


class HealthService:
    """Estado operativo separado por dependencia (§8).

    No expone detalles sensibles: solo el estado y contadores agregados.
    """

    def __init__(
        self,
        *,
        probe: Probe,
        mail: MailOutboxPort,
        clock: Clock,
    ) -> None:
        self._probe = probe
        self._mail = mail
        self._clock = clock

    async def dependencies(self) -> dict[str, dict[str, object]]:
        postgres: dict[str, object] = {"status": "ok"}
        try:
            await self._probe()
        except Exception as exc:  # noqa: BLE001 - se reporta sin detalles sensibles
            postgres = {"status": "unavailable", "error": type(exc).__name__}
        pending = await self._mail.pending_count()
        oldest = await self._mail.oldest_pending_at()
        mail_status = "ok"
        if oldest is not None:
            age = (self._clock.now() - oldest).total_seconds()
            if age > 600:
                mail_status = "degraded"
        return {
            "wmls": {"status": "ok"},
            "admin_api": {"status": "ok"},
            "postgresql": postgres,
            "mail": {"status": mail_status, "pending": pending},
        }

    async def overall(self) -> str:
        dependencies = await self.dependencies()
        statuses = {item["status"] for item in dependencies.values()}
        if "unavailable" in statuses:
            return "unavailable"
        if "degraded" in statuses:
            return "degraded"
        return "available"

    async def ready(self) -> bool:
        dependencies = await self.dependencies()
        return dependencies["postgresql"]["status"] == "ok"


Probe = Callable[[], Awaitable[None]]
