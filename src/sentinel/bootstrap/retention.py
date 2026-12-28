"""Tareas de retención que corren dentro del proceso de la API.

El borrado de cuentas archivadas es idempotente: si una pasada falla, la
siguiente retoma lo pendiente sin duplicar efectos.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import timedelta

from sentinel.audit_config.domain import (
    SYSTEM_SERVICE_RETENTION,
    AuditChannel,
    AuditResult,
)
from sentinel.bootstrap.container import Container
from sentinel.shared.errors import ConflictError

logger = logging.getLogger(__name__)

RETENTION_INTERVAL = timedelta(hours=1)


async def purge_archived_service_accounts(container: Container) -> int:
    """Elimina las cuentas archivadas en versiones anteriores cuyo plazo venció.

    Cada cuenta va en su propia transacción: si una no se puede eliminar (por ejemplo,
    tiene personas vinculadas), las demás siguen y la siguiente pasada lo reintenta.
    """
    async with container.request() as services:
        expired = [account.id for account in await services.identities.expired_archived_accounts()]
    purged = 0
    for account_id in expired:
        try:
            async with container.request() as services:
                released = await services.repos.assignments.release_owner(account_id)
                account = await services.identities.delete_service_account(account_id)
                await services.audit.record(
                    actor_id=None,
                    actor_name=SYSTEM_SERVICE_RETENTION,
                    channel=AuditChannel.SYSTEM,
                    action="service-account.purged",
                    result=AuditResult.SUCCESS,
                    correlation_id=f"retention:{account.id}",
                    object_type="service_account",
                    object_uid=account.id,
                    details={
                        "service": SYSTEM_SERVICE_RETENTION,
                        "name": account.name,
                        "released_objects": released,
                    },
                )
            purged += 1
        except ConflictError as exc:
            logger.warning("No se pudo purgar la cuenta archivada %s: %s", account_id, exc)
    return purged


async def run_retention_forever(
    container: Container, interval: timedelta = RETENTION_INTERVAL
) -> None:
    while True:
        try:
            purged = await purge_archived_service_accounts(container)
            if purged:
                logger.info("Retención: %s cuenta(s) archivada(s) borrada(s)", purged)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - la tarea no debe morir por una pasada fallida
            logger.exception("Ciclo de retención falló")
        await asyncio.sleep(interval.total_seconds())
