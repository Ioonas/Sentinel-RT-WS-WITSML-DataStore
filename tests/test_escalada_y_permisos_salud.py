"""Escalada a superadministrador, destinatarios enmascarados y permiso de estado."""

from __future__ import annotations

import pytest
from httpx import AsyncClient

from sentinel.bootstrap.container import Container
from sentinel.identity_access.domain import HumanRole
from tests.conftest import ADMIN_PASSWORD


async def _crear(container: Container, email: str, role: HumanRole) -> str:
    async with container.request() as services:
        user = await services.identities.create_admin_user(
            email=email,
            display_name="Persona de Prueba",
            role=role,
            password=ADMIN_PASSWORD,
        )
    return user.id


async def _entrar(client: AsyncClient, email: str) -> dict[str, str]:
    client.cookies.clear()
    response = await client.post(
        "/admin-api/v1/auth/sessions", json={"email": email, "password": ADMIN_PASSWORD}
    )
    assert response.status_code == 200, response.text
    return {"x-csrf-token": client.cookies.get("sentinel_csrf") or ""}


async def _como_seguridad(client: AsyncClient, container: Container) -> dict[str, str]:
    await _crear(container, "seguridad@example.com", HumanRole.SECURITY_ADMIN)
    return await _entrar(client, "seguridad@example.com")


async def _invitar(client: AsyncClient, headers: dict[str, str], role: HumanRole):
    return await client.post(
        "/admin-api/v1/invitations",
        json={"email": "nueva@example.com", "role": role.value},
        headers=headers,
    )


# --- A. Escalada de privilegios -------------------------------------------


async def test_seguridad_no_invita_superadministrador(
    admin_client: AsyncClient, container: Container
) -> None:
    headers = await _como_seguridad(admin_client, container)

    response = await _invitar(admin_client, headers, HumanRole.SUPERADMIN)

    assert response.status_code == 403, response.text
    assert (await admin_client.get("/admin-api/v1/invitations")).json() == []


async def test_superadministrador_invita_superadministrador(
    admin_client: AsyncClient, container: Container
) -> None:
    headers = await _entrar(admin_client, "admin@example.com")

    response = await _invitar(admin_client, headers, HumanRole.SUPERADMIN)

    assert response.status_code == 201, response.text


async def test_seguridad_invita_administrador(
    admin_client: AsyncClient, container: Container
) -> None:
    headers = await _como_seguridad(admin_client, container)

    response = await _invitar(admin_client, headers, HumanRole.ADMIN)

    assert response.status_code == 201, response.text


async def test_seguridad_no_reenvia_invitacion_de_superadministrador(
    admin_client: AsyncClient, container: Container
) -> None:
    headers = await _entrar(admin_client, "admin@example.com")
    created = await _invitar(admin_client, headers, HumanRole.SUPERADMIN)
    invitation_id = created.json()["id"]
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.post(
        f"/admin-api/v1/invitations/{invitation_id}/resend", headers=headers
    )

    assert response.status_code == 403, response.text
    pending = (await admin_client.get("/admin-api/v1/invitations")).json()
    assert [item["id"] for item in pending] == [invitation_id]


@pytest.mark.parametrize(
    "change",
    [
        {"role": "auditor"},
        {"enabled": False},
        {"display_name": "Otro Nombre"},
        {"permissions": []},
    ],
)
async def test_seguridad_no_modifica_superadministrador(
    admin_client: AsyncClient, container: Container, change: dict[str, object]
) -> None:
    target = await _crear(container, "jefa@example.com", HumanRole.SUPERADMIN)
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}", json=change, headers=headers
    )

    assert response.status_code == 403, response.text
    after = (await admin_client.get(f"/admin-api/v1/admin-users/{target}")).json()
    assert (after["role"], after["enabled"], after["display_name"]) == (
        "superadministrador",
        True,
        "Persona de Prueba",
    )


async def test_seguridad_no_asigna_rol_superadministrador(
    admin_client: AsyncClient, container: Container
) -> None:
    target = await _crear(container, "auditora@example.com", HumanRole.AUDITOR)
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}",
        json={"role": "superadministrador"},
        headers=headers,
    )

    assert response.status_code == 403, response.text


@pytest.mark.parametrize(
    ("method", "suffix"),
    [
        ("DELETE", ""),
        ("POST", "/reset-password"),
        ("POST", "/sessions/revoke-all"),
        ("DELETE", "/sessions/{reference}"),
    ],
)
async def test_seguridad_no_toca_cuenta_ni_sesiones_de_superadministrador(
    admin_client: AsyncClient, container: Container, method: str, suffix: str
) -> None:
    target = await _crear(container, "jefa@example.com", HumanRole.SUPERADMIN)
    await _entrar(admin_client, "jefa@example.com")
    headers = await _como_seguridad(admin_client, container)
    sessions_url = f"/admin-api/v1/admin-users/{target}/sessions"
    before = (await admin_client.get(sessions_url)).json()
    path = suffix.format(reference=before[0]["reference"])

    response = await admin_client.request(
        method, f"/admin-api/v1/admin-users/{target}{path}", headers=headers
    )

    assert response.status_code == 403, response.text
    assert (await admin_client.get(sessions_url)).json() == before


async def test_seguridad_sigue_modificando_otros_roles(
    admin_client: AsyncClient, container: Container
) -> None:
    target = await _crear(container, "auditora@example.com", HumanRole.AUDITOR)
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}", json={"role": "administrador_seguridad"},
        headers=headers,
    )

    assert response.status_code == 200, response.text


async def test_superadministrador_modifica_superadministrador(
    admin_client: AsyncClient, container: Container
) -> None:
    target = await _crear(container, "jefa@example.com", HumanRole.SUPERADMIN)
    headers = await _entrar(admin_client, "admin@example.com")

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}", json={"enabled": False}, headers=headers
    )

    assert response.status_code == 200, response.text


# --- B. Destinatarios en la bandeja de correo ------------------------------


@pytest.mark.parametrize(
    ("email", "expected"),
    [
        ("operador@example.com", "d***@example.com"),
        ("seguridad@example.com", "destinataria@example.com"),
        ("admin@example.com", "destinataria@example.com"),
    ],
)
async def test_bandeja_de_correo_enmascara_segun_rol(
    admin_client: AsyncClient, container: Container, email: str, expected: str
) -> None:
    await _crear(container, "operador@example.com", HumanRole.OPERATOR)
    await _crear(container, "seguridad@example.com", HumanRole.SECURITY_ADMIN)
    async with container.request() as services:
        await services.mail.enqueue_account_deleted("destinataria@example.com")
    await _entrar(admin_client, email)

    response = await admin_client.get("/admin-api/v1/mail-outbox")

    assert response.status_code == 200, response.text
    assert [item["recipient"] for item in response.json()["items"]] == [expected]


# --- C. Estado del servicio ------------------------------------------------


@pytest.mark.parametrize("endpoint", ["resources", "services"])
@pytest.mark.parametrize(
    ("role", "status_code"),
    [
        (HumanRole.AUDITOR, 403),
        (HumanRole.OPERATOR, 200),
        (HumanRole.SECURITY_ADMIN, 200),
    ],
)
async def test_estado_del_servidor_requiere_permiso_de_salud(
    admin_client: AsyncClient,
    container: Container,
    endpoint: str,
    role: HumanRole,
    status_code: int,
) -> None:
    await _crear(container, "quien@example.com", role)
    await _entrar(admin_client, "quien@example.com")

    response = await admin_client.get(f"/admin-api/v1/server-config/{endpoint}")

    assert response.status_code == status_code, response.text
