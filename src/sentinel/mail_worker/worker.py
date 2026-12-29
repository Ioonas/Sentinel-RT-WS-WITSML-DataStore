"""Worker SMTP que consume la cola de correo de PostgreSQL.

El envío ocurre fuera de la solicitud HTTP: un fallo de SMTP nunca detiene la
Store API ni la API administrativa (§8).

Cada ciclo tiene tres fases y ninguna mantiene una transacción abierta durante
la conexión SMTP:

1. Reclamar: una transacción corta marca los correos como "sending" con un
   arrendamiento (locked_until) y la confirma antes de enviar nada.
2. Enviar: cada correo se envía sin transacción de base de datos.
3. Finalizar: cada correo se marca como enviado o fallido en su propia
   transacción corta, con su registro de auditoría si falló.

La entrega es al-menos-una-vez: si el proceso cae después de que el servidor SMTP
aceptó el mensaje pero antes de marcarlo como enviado, el arrendamiento vence y
el correo puede enviarse de nuevo.
"""

from __future__ import annotations

import asyncio
import logging
import smtplib
from dataclasses import dataclass
from datetime import datetime, timedelta
from email.message import EmailMessage

from sentinel.audit_config.domain import (
    SERVICE_MAIL_WORKER,
    SYSTEM_SERVICE_MAIL,
    AuditChannel,
    AuditResult,
    MailJob,
)
from sentinel.bootstrap.container import Container
from sentinel.bootstrap.restart import ServiceLifecycle
from sentinel.bootstrap.settings import Settings

logger = logging.getLogger(__name__)

BATCH_SIZE = 10
# Margen sobre el peor caso de un envío: conexión, STARTTLS, login y DATA, cada
# uno limitado por smtp_timeout_seconds.
LEASE_MARGIN_SECONDS = 30
MAX_BACKOFF_SECONDS = 3600


@dataclass(frozen=True)
class DeliveryPolicy:
    sender: str
    backoff_base_seconds: int
    max_attempts: int


def es_rechazo_permanente(exc: BaseException) -> bool:
    """True si el servidor rechazó el correo y reintentarlo no lo arreglaría.

    Los errores de autenticación y de remitente son de configuración: el correo se
    reintenta para no descartarlo mientras se corrige el servidor.
    """
    if isinstance(exc, (smtplib.SMTPAuthenticationError, smtplib.SMTPSenderRefused)):
        return False
    if isinstance(exc, smtplib.SMTPRecipientsRefused):
        return True
    if isinstance(exc, smtplib.SMTPResponseException):
        return 500 <= exc.smtp_code < 600
    return False


class MailWorker:
    def __init__(self, container: Container) -> None:
        self._container = container
        self._settings = container.settings

    def _lease(self) -> timedelta:
        seconds = self._settings.smtp_timeout_seconds * 4 + LEASE_MARGIN_SECONDS
        return timedelta(seconds=seconds)

    async def claim_batch(self, now: datetime) -> list[MailJob]:
        """Fase 1: reclama un lote y confirma la reclamación antes de enviar."""
        async with self._container.request() as services:
            config = await services.config.get()
            return await services.repos.mail.claim_pending(
                now,
                limit=BATCH_SIZE,
                lease=self._lease(),
                max_attempts=config.mail_max_attempts,
            )

    async def _policy(self) -> DeliveryPolicy:
        async with self._container.request() as services:
            config = await services.config.get()
        return DeliveryPolicy(
            sender=config.mail_from or self._settings.smtp_from,
            backoff_base_seconds=config.mail_backoff_base_seconds,
            max_attempts=config.mail_max_attempts,
        )

    async def run_once(self) -> int:
        now = self._container.clock.now()
        jobs = await self.claim_batch(now)
        if not jobs:
            return 0
        policy = await self._policy()
        for job in jobs:
            try:
                await self._deliver(job, policy)
            except Exception:  # noqa: BLE001 - un fallo de un correo no detiene el lote
                logger.exception("Correo %s no pudo finalizarse", job.id)
        return len(jobs)

    async def _deliver(self, job: MailJob, policy: DeliveryPolicy) -> None:
        """Fases 2 y 3 para un correo."""
        try:
            # Fase 2: el envío no tiene transacción de base de datos abierta.
            await asyncio.to_thread(self._send, job, policy.sender)
        except Exception as exc:  # noqa: BLE001 - se registra sin secretos
            await self._record_failure(job, exc, policy)
            return
        # Fase 3: marca como enviado en una transacción corta.
        async with self._container.request() as services:
            await services.repos.mail.mark_sent(job.id, self._container.clock.now())
        logger.info("Correo %s enviado a %s", job.id, job.recipient)

    async def _record_failure(
        self, job: MailJob, exc: Exception, policy: DeliveryPolicy
    ) -> None:
        now = self._container.clock.now()
        permanent = es_rechazo_permanente(exc)
        delay = min(MAX_BACKOFF_SECONDS, policy.backoff_base_seconds * (2 ** min(job.attempts, 6)))
        async with self._container.request() as services:
            await services.repos.mail.mark_failed(
                job.id,
                type(exc).__name__,
                now + timedelta(seconds=delay),
                max_attempts=policy.max_attempts,
                permanent=permanent,
            )
            await services.audit.record(
                actor_id=None,
                actor_name=SYSTEM_SERVICE_MAIL,
                channel=AuditChannel.MAIL,
                action="mail.delivery.failed",
                result=AuditResult.ERROR,
                correlation_id=f"mail:{job.id}",
                details={
                    "service": SYSTEM_SERVICE_MAIL,
                    "job": job.id,
                    "kind": job.kind,
                    "attempts": job.attempts,
                    "permanent": permanent,
                },
            )
        logger.warning(
            "Correo %s falló (intento %s, permanente=%s): %s",
            job.id,
            job.attempts,
            permanent,
            type(exc).__name__,
        )

    def _send(self, job: MailJob, sender: str) -> None:
        settings = self._settings
        message = EmailMessage()
        message["From"] = sender
        message["To"] = job.recipient
        message["Subject"] = job.subject
        message.set_content(job.body)

        with smtplib.SMTP(
            settings.smtp_host, settings.smtp_port, timeout=settings.smtp_timeout_seconds
        ) as client:
            if settings.smtp_starttls:
                client.starttls()
            if settings.smtp_user:
                client.login(settings.smtp_user, settings.smtp_password)
            client.send_message(message)


async def run_forever(settings: Settings | None = None) -> None:
    resolved = settings or Settings()
    container = Container(resolved)
    worker = MailWorker(container)
    lifecycle = ServiceLifecycle(container, SERVICE_MAIL_WORKER)
    logger.info("Worker de correo iniciado (intervalo %ss)", resolved.mail_worker_interval_seconds)
    await lifecycle.start()
    try:
        while not lifecycle.restart_event.is_set():
            # Mientras drena no toma lotes nuevos; el lote en curso termina antes de salir.
            if lifecycle.draining:
                await asyncio.sleep(resolved.mail_worker_interval_seconds)
                continue
            lifecycle.in_flight += 1
            try:
                processed = await worker.run_once()
            except Exception:  # noqa: BLE001 - el worker no debe morir por un ciclo
                logger.exception("Ciclo del worker de correo falló")
                processed = 0
            finally:
                lifecycle.in_flight -= 1
            if not processed:
                await asyncio.sleep(resolved.mail_worker_interval_seconds)
        logger.warning("Worker de correo se detiene para reiniciarse")
    finally:
        await lifecycle.stop()
        await container.dispose()
