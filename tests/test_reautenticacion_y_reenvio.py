"""Edición sin cambio de acceso, asignación de roles, reenvío y reautenticación."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import text

from sentinel.bootstrap.container import Container
from sentinel.identity_access.domain import AdminPermission, HumanRole
from tests.conftest import ADMIN_PASSWORD

IDENTIDADES = AdminPermission.IDENTITY_WRITE.value
AJENO = AdminPermission.CONFIG_WRITE.value  # el administrador de seguridad no lo tiene
PROPIO = AdminPermission.AUDIT_READ.value  # el administrador de seguridad sí lo tiene
REENVIO = "admin.invitations.resend"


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


async def _como_seguridad(client: AsyncClient, container: Container) -> dict[str, str]:
    await _crear(container, "seguridad@example.com", HumanRole.SECURITY_ADMIN)
    return await _entrar(client, "seguridad@example.com")


async def _usuario(client: AsyncClient, user_id: str) -> dict[str, object]:
    return (await client.get(f"/admin-api/v1/admin-users/{user_id}")).json()


async def _invitacion(
    container: Container, role: HumanRole, permissions: set[str] | None = None
) -> str:
    async with container.request() as services:
        invitation, _ = await services.identities.create_invitation(
            email="nueva@example.com", role=role, created_by="prueba", permissions=permissions
        )
    return invitation.id


async def _vencer_autenticacion(container: Container) -> None:
    async with container.engine.begin() as connection:
        await connection.execute(
            text("UPDATE admin_sessions SET authenticated_at = :cuando"),
            {"cuando": datetime.now(UTC) - timedelta(hours=1)},
        )


async def _detalles(client: AsyncClient, action: str) -> list[dict[str, object]]:
    await _entrar(client, "admin@example.com")
    page = await client.get("/admin-api/v1/audit-events", params={"action": action})
    return [event["details"] for event in page.json()["items"]]


# --- S1. Editar nombre o estado no exige tener los permisos del editado -----


@pytest.mark.parametrize(
    "change",
    [
        {"display_name": "Nombre Nuevo"},
        {"enabled": False},
        # La interfaz reenvía rol y permisos sin cambios.
        {"display_name": "Nombre Nuevo", "role": "administrador", "permissions": [AJENO]},
    ],
)
async def test_seguridad_edita_administrador_con_permisos_que_no_tiene(
    admin_client: AsyncClient, container: Container, change: dict[str, object]
) -> None:
    target = await _crear(container, "delegada@example.com", HumanRole.ADMIN, {AJENO})
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}", json=change, headers=headers
    )

    assert response.status_code == 200, response.text
    assert response.json()["permissions"] == [AJENO]


async def test_seguridad_no_cambia_permisos_de_administrador_con_permisos_ajenos(
    admin_client: AsyncClient, container: Container
) -> None:
    target = await _crear(container, "delegada@example.com", HumanRole.ADMIN, {AJENO})
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}",
        json={"permissions": [AJENO, PROPIO]},
        headers=headers,
    )

    assert response.status_code == 403, response.text
    assert (await _usuario(admin_client, target))["permissions"] == [AJENO]


# --- S2. Solo se asignan roles cuyos permisos se tienen --------------------


@pytest.mark.parametrize(
    ("role", "status_code"),
    [("operador", 403), ("auditor", 403), ("administrador_seguridad", 201)],
)
async def test_seguridad_invita_solo_roles_dentro_de_sus_permisos(
    admin_client: AsyncClient, container: Container, role: str, status_code: int
) -> None:
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.post(
        "/admin-api/v1/invitations",
        json={"email": "nueva@example.com", "role": role},
        headers=headers,
    )

    assert response.status_code == status_code, response.text


@pytest.mark.parametrize(
    ("role", "status_code"),
    [("operador", 403), ("auditor", 403), ("administrador_seguridad", 200)],
)
async def test_seguridad_asigna_solo_roles_dentro_de_sus_permisos(
    admin_client: AsyncClient, container: Container, role: str, status_code: int
) -> None:
    target = await _crear(container, "delegada@example.com", HumanRole.ADMIN, {IDENTIDADES})
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}", json={"role": role}, headers=headers
    )

    assert response.status_code == status_code, response.text
    expected = role if status_code == 200 else "administrador"
    assert (await _usuario(admin_client, target))["role"] == expected


# --- S3. Permiso de reenvío ------------------------------------------------


@pytest.mark.parametrize(
    ("role", "permissions", "status_code"),
    [
        (HumanRole.SECURITY_ADMIN, None, 201),
        (HumanRole.ADMIN, {REENVIO}, 201),
        (HumanRole.ADMIN, {IDENTIDADES}, 403),
        (HumanRole.OPERATOR, None, 403),
        (HumanRole.AUDITOR, None, 403),
    ],
)
async def test_reenvio_exige_permiso_de_reenvio(
    admin_client: AsyncClient,
    container: Container,
    role: HumanRole,
    permissions: set[str] | None,
    status_code: int,
) -> None:
    invitation_id = await _invitacion(container, HumanRole.ADMIN)
    await _crear(container, "quien@example.com", role, permissions)
    headers = await _entrar(admin_client, "quien@example.com")

    response = await admin_client.post(
        f"/admin-api/v1/invitations/{invitation_id}/resend", headers=headers
    )

    assert response.status_code == status_code, response.text


@pytest.mark.parametrize(
    ("role", "permissions"),
    [(HumanRole.AUDITOR, None), (HumanRole.ADMIN, {AJENO})],
)
async def test_reenvio_no_concede_permisos_ajenos(
    admin_client: AsyncClient,
    container: Container,
    role: HumanRole,
    permissions: set[str] | None,
) -> None:
    invitation_id = await _invitacion(container, role, permissions)
    headers = await _como_seguridad(admin_client, container)

    response = await admin_client.post(
        f"/admin-api/v1/invitations/{invitation_id}/resend", headers=headers
    )

    assert response.status_code == 403, response.text
    pending = (await admin_client.get("/admin-api/v1/invitations")).json()
    assert [item["id"] for item in pending] == [invitation_id]


async def test_permiso_de_reenvio_se_puede_delegar_y_aparece_en_la_lista(
    admin_client: AsyncClient,
) -> None:
    headers = await _entrar(admin_client, "admin@example.com")

    names = [item["name"] for item in (await admin_client.get("/admin-api/v1/permissions")).json()]
    created = await admin_client.post(
        "/admin-api/v1/invitations",
        json={"email": "nueva@example.com", "role": "administrador", "permissions": [REENVIO]},
        headers=headers,
    )

    assert REENVIO in names
    assert created.status_code == 201, created.text


# --- S4. Reautenticación al asignar roles o permisos -----------------------


@pytest.mark.parametrize("change", [{"role": "operador"}, {"permissions": [PROPIO]}])
async def test_cambiar_rol_o_permisos_exige_reautenticacion_y_queda_auditado(
    admin_client: AsyncClient, container: Container, change: dict[str, object]
) -> None:
    target = await _crear(container, "delegada@example.com", HumanRole.ADMIN, {IDENTIDADES})
    headers = await _entrar(admin_client, "admin@example.com")
    url = f"/admin-api/v1/admin-users/{target}"
    await _vencer_autenticacion(container)

    expired = await admin_client.patch(url, json=change, headers=headers)

    assert expired.status_code == 403, expired.text
    assert expired.json()["error"] == "reauth_required"
    assert (await _usuario(admin_client, target))["permissions"] == [IDENTIDADES]

    renewed = await admin_client.post(
        "/admin-api/v1/auth/reauthentication",
        json={"password": ADMIN_PASSWORD},
        headers=headers,
    )
    assert renewed.status_code == 204, renewed.text
    response = await admin_client.patch(url, json=change, headers=headers)

    assert response.status_code == 200, response.text
    assert [d["reauthenticated"] for d in await _detalles(admin_client, "admin-user.updated")] == [
        True
    ]


@pytest.mark.parametrize("change", [{"display_name": "Nombre Nuevo"}, {"enabled": False}])
async def test_cambiar_nombre_o_estado_no_exige_reautenticacion(
    admin_client: AsyncClient, container: Container, change: dict[str, object]
) -> None:
    target = await _crear(container, "delegada@example.com", HumanRole.ADMIN, {IDENTIDADES})
    headers = await _entrar(admin_client, "admin@example.com")
    await _vencer_autenticacion(container)

    response = await admin_client.patch(
        f"/admin-api/v1/admin-users/{target}", json=change, headers=headers
    )

    assert response.status_code == 200, response.text
    assert [
        "reauthenticated" in d for d in await _detalles(admin_client, "admin-user.updated")
    ] == [False]


async def test_invitar_exige_reautenticacion_y_queda_auditado(
    admin_client: AsyncClient, container: Container
) -> None:
    headers = await _entrar(admin_client, "admin@example.com")
    body = {"email": "nueva@example.com", "role": "auditor"}
    await _vencer_autenticacion(container)

    expired = await admin_client.post("/admin-api/v1/invitations", json=body, headers=headers)

    assert expired.status_code == 403, expired.text
    assert expired.json()["error"] == "reauth_required"

    await admin_client.post(
        "/admin-api/v1/auth/reauthentication",
        json={"password": ADMIN_PASSWORD},
        headers=headers,
    )
    response = await admin_client.post("/admin-api/v1/invitations", json=body, headers=headers)

    assert response.status_code == 201, response.text
    assert [d["reauthenticated"] for d in await _detalles(admin_client, "invitation.created")] == [
        True
    ]


@pytest.mark.parametrize(
    "action", ["invitation.resent", "service-account.web-access.invited"]
)
async def test_reenvio_y_acceso_web_registran_la_reautenticacion(
    admin_client: AsyncClient, container: Container, action: str
) -> None:
    headers = await _entrar(admin_client, "admin@example.com")
    if action == "invitation.resent":
        invitation_id = await _invitacion(container, HumanRole.ADMIN)
        response = await admin_client.post(
            f"/admin-api/v1/invitations/{invitation_id}/resend", headers=headers
        )
    else:
        account = await admin_client.post(
            "/admin-api/v1/service-accounts",
            json={
                "name": "acme.web",
                "role": "reader",
                "grants": [{"object_type": "*", "action": "read"}],
                "well_scope": [],
            },
            headers=headers,
        )
        assert account.status_code == 201, account.text
        response = await admin_client.post(
            f"/admin-api/v1/service-accounts/{account.json()['account']['id']}/web-access",
            json={"email": "lectora@example.com"},
            headers=headers,
        )

    assert response.status_code == 201, response.text
    assert [d["reauthenticated"] for d in await _detalles(admin_client, action)] == [True]
