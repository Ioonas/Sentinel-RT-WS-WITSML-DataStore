"""Acceso web vinculado dentro de los permisos propios y sustitución de invitaciones."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient, Response
from sqlalchemy import text

from sentinel.bootstrap.container import Container
from sentinel.identity_access.domain import ROLE_PERMISSIONS, AdminPermission, HumanRole
from tests.test_reautenticacion_y_reenvio import (
    IDENTIDADES,
    REENVIO,
    _como_seguridad,
    _crear,
    _entrar,
)

# Delegado que puede dar acceso web: identidades más todo lo del lector vinculado.
VINCULA = {IDENTIDADES} | set(ROLE_PERMISSIONS[HumanRole.LINKED_READER.value])
CORREO = "nueva@example.com"


async def _cuenta(client: AsyncClient) -> str:
    headers = await _entrar(client, "admin@example.com")
    response = await client.post(
        "/admin-api/v1/service-accounts",
        json={
            "name": "acme.web",
            "role": "reader",
            "grants": [{"object_type": "*", "action": "read"}],
            "well_scope": [],
        },
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()["account"]["id"]


async def _delegado(
    client: AsyncClient, container: Container, permissions: set[str]
) -> dict[str, str]:
    await _crear(container, "delegada@example.com", HumanRole.ADMIN, permissions)
    return await _entrar(client, "delegada@example.com")


async def _invitar(
    client: AsyncClient, headers: dict[str, str], account_id: str | None = None
) -> Response:
    """Invitación por el formulario general o, con cuenta, por el acceso web vinculado."""
    if account_id is None:
        return await client.post(
            "/admin-api/v1/invitations",
            json={"email": CORREO, "role": "administrador"},
            headers=headers,
        )
    return await client.post(
        f"/admin-api/v1/service-accounts/{account_id}/web-access",
        json={"email": CORREO},
        headers=headers,
    )


async def _pendientes(client: AsyncClient) -> list[str]:
    await _entrar(client, "admin@example.com")
    return [item["id"] for item in (await client.get("/admin-api/v1/invitations")).json()]


# --- G1. El acceso web vinculado no concede permisos ajenos ----------------


async def test_seguridad_no_da_acceso_web_vinculado(
    admin_client: AsyncClient, container: Container
) -> None:
    account_id = await _cuenta(admin_client)
    headers = await _como_seguridad(admin_client, container)

    response = await _invitar(admin_client, headers, account_id)

    assert response.status_code == 403, response.text
    assert await _pendientes(admin_client) == []


@pytest.mark.parametrize("quien", ["superadministrador", "delegado"])
async def test_quien_tiene_los_permisos_da_acceso_web_vinculado(
    admin_client: AsyncClient, container: Container, quien: str
) -> None:
    account_id = await _cuenta(admin_client)
    headers = (
        await _entrar(admin_client, "admin@example.com")
        if quien == "superadministrador"
        else await _delegado(admin_client, container, VINCULA)
    )

    response = await _invitar(admin_client, headers, account_id)

    assert response.status_code == 201, response.text


async def test_seguridad_no_asigna_lector_vinculado_por_edicion(
    admin_client: AsyncClient, container: Container
) -> None:
    target = await _crear(container, "otra@example.com", HumanRole.ADMIN, {IDENTIDADES})
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}",
        json={"role": "lector_vinculado"},
        headers=headers,
    )

    assert response.status_code == 403, response.text


# --- G2. Sustituir una invitación pendiente exige el permiso de reenvío -----


async def _previa(
    client: AsyncClient, account_id: str | None, *, cancelada: bool
) -> str:
    headers = await _entrar(client, "admin@example.com")
    created = await _invitar(client, headers, account_id)
    assert created.status_code == 201, created.text
    invitation_id = created.json()["id"]
    if cancelada:
        revoked = await client.post(
            f"/admin-api/v1/invitations/{invitation_id}/revoke", headers=headers
        )
        assert revoked.status_code == 200, revoked.text
    return invitation_id


@pytest.mark.parametrize("cancelada", [False, True])
@pytest.mark.parametrize("vinculada", [False, True])
async def test_sustituir_invitacion_sin_permiso_de_reenvio(
    admin_client: AsyncClient, container: Container, cancelada: bool, vinculada: bool
) -> None:
    account_id = await _cuenta(admin_client) if vinculada else None
    invitation_id = await _previa(admin_client, account_id, cancelada=cancelada)
    headers = await _delegado(admin_client, container, VINCULA)

    response = await _invitar(admin_client, headers, account_id)

    assert response.status_code == 403, response.text
    assert await _pendientes(admin_client) == ([] if cancelada else [invitation_id])


@pytest.mark.parametrize("cancelada", [False, True])
async def test_delegado_con_reenvio_sustituye_la_invitacion(
    admin_client: AsyncClient, container: Container, cancelada: bool
) -> None:
    await _previa(admin_client, None, cancelada=cancelada)
    headers = await _delegado(admin_client, container, {IDENTIDADES, REENVIO})

    response = await _invitar(admin_client, headers)

    assert response.status_code == 201, response.text


async def test_delegado_con_reenvio_repone_el_acceso_web_cancelado(
    admin_client: AsyncClient, container: Container
) -> None:
    account_id = await _cuenta(admin_client)
    await _previa(admin_client, account_id, cancelada=True)
    headers = await _delegado(admin_client, container, VINCULA | {REENVIO})

    response = await _invitar(admin_client, headers, account_id)

    assert response.status_code == 201, response.text


async def test_seguridad_sustituye_porque_su_rol_incluye_reenvio(
    admin_client: AsyncClient, container: Container
) -> None:
    assert AdminPermission.INVITATIONS_RESEND.value in ROLE_PERMISSIONS[
        HumanRole.SECURITY_ADMIN.value
    ]
    await _previa(admin_client, None, cancelada=True)
    headers = await _como_seguridad(admin_client, container)

    response = await _invitar(admin_client, headers)

    assert response.status_code == 201, response.text


@pytest.mark.parametrize("quien", ["seguridad", "delegado"])
async def test_sin_invitacion_pendiente_se_invita_como_siempre(
    admin_client: AsyncClient, container: Container, quien: str
) -> None:
    headers = (
        await _como_seguridad(admin_client, container)
        if quien == "seguridad"
        else await _delegado(admin_client, container, {IDENTIDADES})
    )

    response = await _invitar(admin_client, headers)

    assert response.status_code == 201, response.text


async def test_invitacion_cancelada_y_ya_vencida_no_exige_reenvio(
    admin_client: AsyncClient, container: Container
) -> None:
    await _previa(admin_client, None, cancelada=True)
    async with container.engine.begin() as connection:
        await connection.execute(
            text("UPDATE invitations SET expires_at = :cuando"),
            {"cuando": datetime.now(UTC) - timedelta(hours=1)},
        )
    headers = await _delegado(admin_client, container, {IDENTIDADES})

    response = await _invitar(admin_client, headers)

    assert response.status_code == 201, response.text
