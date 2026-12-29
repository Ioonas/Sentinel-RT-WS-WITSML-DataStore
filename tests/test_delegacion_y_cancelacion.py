"""Autoescalada, delegación de permisos, reintento de correo y cancelación de invitaciones."""

from __future__ import annotations

from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from sentinel.bootstrap.container import Container
from sentinel.identity_access.domain import AdminPermission, HumanRole
from tests.conftest import ADMIN_PASSWORD

IDENTIDADES = AdminPermission.IDENTITY_WRITE.value
AJENO = AdminPermission.CONFIG_WRITE.value  # el administrador de seguridad no lo tiene
PROPIO = AdminPermission.AUDIT_READ.value  # el administrador de seguridad sí lo tiene


async def _crear(
    container: Container, email: str, role: HumanRole, permissions: set[str] | None = None
) -> str:
    async with container.request() as services:
        user = await services.identities.create_admin_user(
            email=email,
            display_name="Persona de Prueba",
            role=role,
            password=ADMIN_PASSWORD,
            permissions=permissions,
        )
    return user.id


async def _entrar(client: AsyncClient, email: str) -> dict[str, str]:
    client.cookies.clear()
    response = await client.post(
        "/admin-api/v1/auth/sessions", json={"email": email, "password": ADMIN_PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"x-csrf-token": client.cookies.get("sentinel_csrf") or ""}


async def _usuario(client: AsyncClient, user_id: str) -> dict[str, object]:
    return (await client.get(f"/admin-api/v1/admin-users/{user_id}")).json()


# --- 1. Nadie modifica su propio rol, permisos ni estado -------------------


@pytest.mark.parametrize(
    ("role", "permissions", "change"),
    [
        (HumanRole.SECURITY_ADMIN, None, {"role": "auditor"}),
        (HumanRole.SECURITY_ADMIN, None, {"enabled": False}),
        (HumanRole.ADMIN, {IDENTIDADES}, {"permissions": [IDENTIDADES, AJENO]}),
        (HumanRole.ADMIN, {IDENTIDADES, PROPIO}, {"permissions": [IDENTIDADES]}),
        (HumanRole.SUPERADMIN, None, {"role": "auditor"}),
        (HumanRole.SUPERADMIN, None, {"enabled": False}),
    ],
)
async def test_nadie_cambia_su_propio_rol_permisos_ni_estado(
    admin_client: AsyncClient,
    container: Container,
    role: HumanRole,
    permissions: set[str] | None,
    change: dict[str, object],
) -> None:
    user_id = await _crear(container, "yo@example.com", role, permissions)
    headers = await _entrar(admin_client, "yo@example.com")
    before = await _usuario(admin_client, user_id)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{user_id}", json=change, headers=headers
    )

    assert response.status_code == 403, response.text
    await _entrar(admin_client, "admin@example.com")
    assert await _usuario(admin_client, user_id) == before


async def test_cambiar_el_nombre_propio_sigue_permitido(
    admin_client: AsyncClient, container: Container
) -> None:
    """La interfaz reenvía rol y estado sin cambios junto con el nombre."""
    user_id = await _crear(container, "yo@example.com", HumanRole.SECURITY_ADMIN)
    headers = await _entrar(admin_client, "yo@example.com")

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{user_id}",
        json={
            "display_name": "Nombre Nuevo",
            "role": "administrador_seguridad",
            "enabled": True,
            "permissions": None,
        },
        headers=headers,
    )

    assert response.status_code == 200, response.text
    assert response.json()["display_name"] == "Nombre Nuevo"


# --- 2. Solo se conceden permisos que se tienen ----------------------------


@pytest.mark.parametrize(
    ("email", "permission", "status_code"),
    [
        ("seguridad@example.com", AJENO, 403),
        ("seguridad@example.com", PROPIO, 201),
        ("admin@example.com", AJENO, 201),
    ],
)
async def test_invitacion_solo_concede_permisos_propios(
    admin_client: AsyncClient,
    container: Container,
    email: str,
    permission: str,
    status_code: int,
) -> None:
    await _crear(container, "seguridad@example.com", HumanRole.SECURITY_ADMIN)
    headers = await _entrar(admin_client, email)

    response = await admin_client.post(
        "/admin-api/v1/invitations",
        json={"email": "nueva@example.com", "role": "administrador", "permissions": [permission]},
        headers=headers,
    )

    assert response.status_code == status_code, response.text
    pending = (await admin_client.get("/admin-api/v1/invitations")).json()
    assert len(pending) == (1 if status_code == 201 else 0)


@pytest.mark.parametrize(
    ("email", "permission", "status_code"),
    [
        ("seguridad@example.com", AJENO, 403),
        ("seguridad@example.com", PROPIO, 200),
        ("admin@example.com", AJENO, 200),
    ],
)
async def test_edicion_solo_concede_permisos_propios(
    admin_client: AsyncClient,
    container: Container,
    email: str,
    permission: str,
    status_code: int,
) -> None:
    await _crear(container, "seguridad@example.com", HumanRole.SECURITY_ADMIN)
    target = await _crear(container, "delegada@example.com", HumanRole.ADMIN, {IDENTIDADES})
    headers = await _entrar(admin_client, email)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}",
        json={"permissions": [permission]},
        headers=headers,
    )

    assert response.status_code == status_code, response.text
    expected = [permission] if status_code == 200 else [IDENTIDADES]
    assert (await _usuario(admin_client, target))["permissions"] == expected


# --- 3. Reintento de correo ------------------------------------------------


@pytest.mark.parametrize(
    ("email", "expected"),
    [
        ("delegada@example.com", "d***@example.com"),
        ("seguridad@example.com", "destinataria@example.com"),
        ("admin@example.com", "destinataria@example.com"),
    ],
)
async def test_reintento_de_correo_enmascara_segun_rol(
    admin_client: AsyncClient, container: Container, email: str, expected: str
) -> None:
    await _crear(container, "delegada@example.com", HumanRole.ADMIN, {IDENTIDADES})
    await _crear(container, "seguridad@example.com", HumanRole.SECURITY_ADMIN)
    async with container.request() as services:
        await services.mail.enqueue_account_deleted("destinataria@example.com")
        job_id = (await services.mail.list_jobs(status=None, kind=None, before=None, limit=1))[0].id
    headers = await _entrar(admin_client, email)

    response = await admin_client.post(
        f"/admin-api/v1/mail-outbox/{job_id}/retry", headers=headers
    )

    assert response.status_code == 200, response.text
    assert response.json()["recipient"] == expected


async def test_operador_no_puede_reintentar_correos(
    admin_client: AsyncClient, container: Container
) -> None:
    await _crear(container, "operador@example.com", HumanRole.OPERATOR)
    headers = await _entrar(admin_client, "operador@example.com")

    response = await admin_client.post(
        "/admin-api/v1/mail-outbox/cualquiera/retry", headers=headers
    )

    assert response.status_code == 403, response.text


# --- 4. Cancelación de invitaciones de superadministrador ------------------


@pytest.mark.parametrize("vencida", [False, True])
@pytest.mark.parametrize(
    ("email", "status_code"),
    [("seguridad@example.com", 403), ("admin@example.com", 200)],
)
async def test_cancelar_invitacion_de_superadministrador(
    admin_client: AsyncClient,
    container: Container,
    email: str,
    status_code: int,
    vencida: bool,
) -> None:
    await _crear(container, "seguridad@example.com", HumanRole.SECURITY_ADMIN)
    async with container.request() as services:
        invitation, _ = await services.identities.create_invitation(
            email="nueva@example.com", role=HumanRole.SUPERADMIN, created_by="prueba"
        )
    if vencida:
        async with container.engine.begin() as connection:
            await connection.execute(
                text("UPDATE invitations SET expires_at = :cuando"),
                {"cuando": invitation.created_at - timedelta(days=1)},
            )
    headers = await _entrar(admin_client, email)

    response = await admin_client.post(
        f"/admin-api/v1/invitations/{invitation.id}/revoke", headers=headers
    )

    assert response.status_code == status_code, response.text


async def test_seguridad_cancela_invitacion_de_otro_rol(
    admin_client: AsyncClient, container: Container
) -> None:
    await _crear(container, "seguridad@example.com", HumanRole.SECURITY_ADMIN)
    async with container.request() as services:
        invitation, _ = await services.identities.create_invitation(
            email="nueva@example.com", role=HumanRole.AUDITOR, created_by="prueba"
        )
    headers = await _entrar(admin_client, "seguridad@example.com")

    response = await admin_client.post(
        f"/admin-api/v1/invitations/{invitation.id}/revoke", headers=headers
    )

    assert response.status_code == 200, response.text
