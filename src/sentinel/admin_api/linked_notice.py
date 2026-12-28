"""Avisos por correo a las personas vinculadas cuando cambia su cuenta de servicio."""

from __future__ import annotations

from sentinel.bootstrap.container import RequestServices


async def notify_linked_readers(
    services: RequestServices,
    account_id: str | None,
    *,
    change: str,
    actor: str,
    reason: str | None = None,
) -> int:
    """Envía un correo a cada persona vinculada a la cuenta. Devuelve cuántos avisos encoló.

    ``change`` describe qué cambió (sin valores ni secretos). Una cuenta sin personas
    vinculadas no encola nada.
    """
    if not account_id:
        return 0
    linked = await services.identities.linked_users(account_id)
    if not linked:
        return 0
    account = await services.identities.get_service_account(account_id)
    for user in linked:
        await services.mail.enqueue_service_account_changed(
            user.email,
            account.name,
            change=change,
            actor=actor,
            reason=reason,
        )
    return len(linked)
