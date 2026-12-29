"""Worker de correo: el lote se confirma antes de enviar, los envíos tienen arrendamiento y
los rechazos permanentes no se reintentan."""

from __future__ import annotations

import smtplib
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from sentinel.audit_config.domain import MailJob
from sentinel.mail_worker.worker import MailWorker
from sentinel.persistence.tables import AuditEventRow

AHORA = datetime(2026, 12, 28, 12, 0, tzinfo=UTC)


async def _encolar(
    container,
    job_id: str,
    *,
    status: str = "pending",
    attempts: int = 0,
    locked_until: datetime | None = None,
) -> None:
    async with container.request() as services:
        await services.repos.mail.enqueue(
            MailJob(
                id=job_id,
                kind="invitation",
                recipient=f"{job_id}@example.mx",
                subject="Su invitación",
                body="Hola",
                status=status,
                attempts=attempts,
                next_attempt_at=None,
                created_at=AHORA,
                locked_until=locked_until,
            )
        )


async def _estado(container, job_id: str) -> MailJob:
    async with container.request() as services:
        job = await services.repos.mail.get_job(job_id)
    assert job is not None
    return job


async def test_el_lote_queda_confirmado_antes_de_enviar(container) -> None:
    await _encolar(container, "j-confirmado")
    worker = MailWorker(container)

    jobs = await worker.claim_batch(AHORA)

    assert [job.id for job in jobs] == ["j-confirmado"]
    # La reclamación ya está confirmada: otra sesión ve "sending" con arrendamiento.
    visto = await _estado(container, "j-confirmado")
    assert visto.status == "sending"
    assert visto.locked_until is not None and visto.locked_until > AHORA


async def test_un_envio_con_arrendamiento_vencido_se_reclama(container) -> None:
    await _encolar(
        container,
        "j-caido",
        status="sending",
        attempts=1,
        locked_until=AHORA - timedelta(minutes=1),
    )

    jobs = await MailWorker(container).claim_batch(AHORA)

    assert [job.id for job in jobs] == ["j-caido"]
    assert (await _estado(container, "j-caido")).attempts == 2


async def test_un_envio_con_arrendamiento_vigente_no_se_reenvia(container) -> None:
    await _encolar(
        container,
        "j-en-curso",
        status="sending",
        attempts=1,
        locked_until=AHORA + timedelta(minutes=1),
    )

    jobs = await MailWorker(container).claim_batch(AHORA)

    assert jobs == []


async def test_un_envio_atascado_sin_intentos_disponibles_queda_fallido(container) -> None:
    await _encolar(
        container,
        "j-agotado",
        status="sending",
        attempts=5,
        locked_until=AHORA - timedelta(minutes=1),
    )

    jobs = await MailWorker(container).claim_batch(AHORA)

    assert jobs == []
    assert (await _estado(container, "j-agotado")).status == "failed"


async def test_envio_correcto_queda_enviado_y_libera_arrendamiento(
    container, monkeypatch
) -> None:
    await _encolar(container, "j-ok")
    monkeypatch.setattr(MailWorker, "_send", lambda self, job, sender: None)

    await MailWorker(container).run_once()

    final = await _estado(container, "j-ok")
    assert final.status == "sent"
    assert final.locked_until is None


async def test_falla_transitoria_reintenta_y_libera_arrendamiento(
    container, monkeypatch
) -> None:
    await _encolar(container, "j-temporal")

    def fallo(self, job, sender):
        raise OSError("conexión rechazada")

    monkeypatch.setattr(MailWorker, "_send", fallo)
    await MailWorker(container).run_once()

    final = await _estado(container, "j-temporal")
    assert final.status == "pending"
    assert final.next_attempt_at is not None
    assert final.locked_until is None
    assert "OSError" in (final.last_error or "")


async def test_rechazo_permanente_falla_de_inmediato_y_audita(container, monkeypatch) -> None:
    await _encolar(container, "j-rechazado")

    def rechazo(self, job, sender):
        raise smtplib.SMTPRecipientsRefused({job.recipient: (550, b"usuario desconocido")})

    monkeypatch.setattr(MailWorker, "_send", rechazo)
    await MailWorker(container).run_once()

    final = await _estado(container, "j-rechazado")
    assert final.status == "failed"
    assert final.attempts == 1
    async with container.session_factory() as session:
        eventos = (
            await session.scalars(
                select(AuditEventRow).where(AuditEventRow.action == "mail.delivery.failed")
            )
        ).all()
    assert len(eventos) == 1


async def test_un_fallo_no_impide_enviar_los_demas_del_lote(container, monkeypatch) -> None:
    await _encolar(container, "a-falla")
    await _encolar(container, "b-ok")

    def por_destino(self, job, sender):
        if job.id == "a-falla":
            raise OSError("temporal")

    monkeypatch.setattr(MailWorker, "_send", por_destino)
    await MailWorker(container).run_once()

    assert (await _estado(container, "b-ok")).status == "sent"
    assert (await _estado(container, "a-falla")).status == "pending"
