"""El operador ve «Roles y acceso» en resumen: sin correos de otras identidades (R13)."""

from __future__ import annotations

from collections import Counter

import pytest
from httpx import AsyncClient

from sentinel.bootstrap.container import Container
from sentinel.identity_access.domain import (
    AdminPermission,
    Grant,
    HumanRole,
    ServiceRole,
    WitsmlAction,
)
from tests.conftest import ADMIN_PASSWORD


async def _crear(container: Container, email: str, name: str, role: HumanRole, **extra) -> None:
    async with container.request() as services:
        await services.identities.create_admin_user(
            email=email,
            display_name=name,
            role=role,
            password=ADMIN_PASSWORD,
            **extra,
        )


async def _entrar(client: AsyncClient, email: str) -> None:
    client.cookies.clear()
    response = await client.post(
        "/admin-api/v1/auth/sessions", json={"email": email, "password": ADMIN_PASSWORD}
    )
    assert response.status_code == 200, response.text


async def test_operador_recibe_resumen_sin_correos(
    admin_client: AsyncClient, container: Container
) -> None:
    await _crear(container, "operador@example.com", "Olga Operadora", HumanRole.OPERATOR)
    await _crear(container, "auditora@example.com", "Ana Auditora", HumanRole.AUDITOR)
    # Sin nombre, el servicio guarda el correo como nombre visible.
    await _crear(container, "sinnombre@example.com", "", HumanRole.AUDITOR)
    await _crear(
        container, "otro@example.com", "Otro <otro@example.com>", HumanRole.SECURITY_ADMIN
    )
    async with container.request() as services:
        await services.identities.create_service_account(
            name="rig.norte",
            role=ServiceRole.READER,
            grants=[Grant(object_type="*", action=WitsmlAction.READ)],
            well_scope=None,
        )
    await _entrar(admin_client, "operador@example.com")

    response = await admin_client.get("/admin-api/v1/access")

    assert response.status_code == 200, response.text
    assert "@" not in response.text
    entries = response.json()
    assert all(entry["summary"] for entry in entries)
    names = {entry["identity"] for entry in entries}
    assert {"Administrador", "Olga Operadora", "Ana Auditora", "rig.norte"} <= names
    assert Counter(entry["role"] for entry in entries) == {
        "superadministrador": 1,
        "operador": 1,
        "auditor": 2,
        "administrador_seguridad": 1,
        "reader": 1,
    }


@pytest.mark.parametrize(
    "role",
    [HumanRole.SUPERADMIN, HumanRole.ADMIN, HumanRole.SECURITY_ADMIN],
)
async def test_roles_de_administracion_siguen_viendo_correos(
    admin_client: AsyncClient, container: Container, role: HumanRole
) -> None:
    extra = (
        {"permissions": [AdminPermission.ROLES_READ.value]} if role == HumanRole.ADMIN else {}
    )
    await _crear(container, "quien@example.com", "Quien Consulta", role, **extra)
    await _entrar(admin_client, "quien@example.com")

    response = await admin_client.get("/admin-api/v1/access")

    assert response.status_code == 200, response.text
    entries = response.json()
    assert {"admin@example.com", "quien@example.com"} <= {e["identity"] for e in entries}
    assert not any(entry.get("summary") for entry in entries)
