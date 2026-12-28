"""Redacción de correos: cada mensaje dice qué pasó, qué hacer y cuándo vence."""

from __future__ import annotations

from datetime import UTC, datetime

import pytest

from sentinel.audit_config.domain import MailJob
from sentinel.audit_config.service import (
    INVITATION_VALID_FOR,
    PASSWORD_RESET_VALID_FOR,
    MailService,
)
from sentinel.identity_access.service import INVITATION_TTL, PASSWORD_RESET_TTL
from sentinel.shared.errors import ValidationError


class _Outbox:
    def __init__(self) -> None:
        self.jobs: list[MailJob] = []

    async def enqueue(self, job: MailJob) -> None:
        self.jobs.append(job)


class _Clock:
    def now(self) -> datetime:
        return datetime(2026, 12, 28, 12, 0, tzinfo=UTC)


class _Ids:
    def new_uid(self) -> str:
        return "job-1"


def _service() -> tuple[MailService, _Outbox]:
    outbox = _Outbox()
    service = MailService(outbox, _Clock(), _Ids(), "https://admin.example.com/")
    return service, outbox


async def test_invitacion_explica_enlace_y_vigencia() -> None:
    service, outbox = _service()
    await service.enqueue_invitation("ana@example.com", "tok123")

    job = outbox.jobs[0]
    assert job.recipient == "ana@example.com"
    assert "https://admin.example.com/admin/accept-invitation?token=tok123" in job.body
    assert "vence en 72 horas" in job.body
    assert "solo sirve una vez" in job.body
    assert "Si no esperaba esta invitación, puede ignorar este mensaje" in job.body
    assert job.subject == "Su invitación a Sentinel RT&WS WITSML DataStore"


async def test_enlace_sin_esquema_no_se_encola() -> None:
    outbox = _Outbox()
    service = MailService(outbox, _Clock(), _Ids(), "admin.example.com")
    with pytest.raises(ValidationError, match="SENTINEL_ADMIN_ORIGIN"):
        await service.enqueue_invitation("ana@example.com", "tok123")
    with pytest.raises(ValidationError, match="SENTINEL_ADMIN_ORIGIN"):
        await service.enqueue_recovery("ana@example.com", "tok456")
    assert outbox.jobs == []


async def test_recuperacion_no_dice_quien_la_pidio_y_vence_en_una_hora() -> None:
    service, outbox = _service()
    await service.enqueue_recovery("ana@example.com", "tok456")

    job = outbox.jobs[0]
    assert "https://admin.example.com/admin/reset-password?token=tok456" in job.body
    assert "vence en 1 hora" in job.body
    assert "Si no pidió este cambio, ignore este mensaje" in job.body


async def test_sesiones_cerradas_concuerdan_en_singular_y_plural() -> None:
    service, outbox = _service()
    await service.enqueue_sessions_closed("ana@example.com", 1)
    await service.enqueue_sessions_closed("ana@example.com", 3)

    assert outbox.jobs[0].body.startswith("Se cerró 1 sesión de su cuenta de administración.")
    assert outbox.jobs[1].body.startswith("Se cerraron 3 sesiones de su cuenta de administración.")


async def test_cuenta_eliminada_indica_que_ya_no_puede_entrar() -> None:
    service, outbox = _service()
    await service.enqueue_account_deleted("ana@example.com")

    body = outbox.jobs[0].body
    assert "Ya no podrá iniciar sesión" in body
    assert "comuníquese con un superadministrador" in body


async def test_vigencias_coinciden_con_las_reglas_de_acceso() -> None:
    assert INVITATION_VALID_FOR == INVITATION_TTL
    assert PASSWORD_RESET_VALID_FOR == PASSWORD_RESET_TTL
