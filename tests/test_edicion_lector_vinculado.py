"""Edición de objetos por lector vinculado: solo dentro de su alcance y siempre auditada."""

from __future__ import annotations

from httpx import ASGITransport, AsyncClient

from sentinel.admin_api.app import create_app
from sentinel.bootstrap.container import Container

LINKED_PASSWORD = "Tinta-Verde-Nube-2026"


async def _create_account(client: AsyncClient, csrf: str, name: str, well_scope: list[str]) -> str:
    response = await client.post(
        "/admin-api/v1/service-accounts",
        headers={"x-csrf-token": csrf},
        json={
            "name": name,
            "role": "writer",
            "grants": [
                {"object_type": "*", "action": "read"},
                {"object_type": "*", "action": "write"},
            ],
            "well_scope": well_scope,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["account"]["id"]


async def _create_well(
    container: Container, client: AsyncClient, csrf: str, uid: str, owner_id: str
) -> None:
    # Igual que WMLS: la cuenta que crea el pozo lo incorpora a su alcance.
    async with container.request() as services:
        await services.identities.add_well_to_scope(owner_id, uid)
    response = await client.post(
        "/admin-api/v1/objects/well",
        headers={"x-csrf-token": csrf},
        json={
            "uid": uid,
            "name": f"Pozo {uid}",
            "owner_id": owner_id,
            "details": {"timeZone": "-06:00", "operator": "Operador original"},
        },
    )
    assert response.status_code == 201, response.text


async def _linked_reader(
    container: Container, admin: AsyncClient, csrf: str, account_id: str, email: str
) -> AsyncClient:
    """Invita a una persona vinculada, acepta la invitación y devuelve su cliente con sesión."""
    async with container.request() as services:
        _, token = await services.identities.invite_linked_user(
            account_id=account_id, email=email, created_by="setup"
        )
        await services.identities.accept_invitation(token, LINKED_PASSWORD, "Revisora")
    transport = ASGITransport(app=create_app(container))
    linked = AsyncClient(transport=transport, base_url="http://testserver")
    login = await linked.post(
        "/admin-api/v1/auth/sessions", json={"email": email, "password": LINKED_PASSWORD}
    )
    assert login.status_code in (200, 201), login.text
    return linked


async def test_lector_edita_nombre_sin_motivo_y_queda_auditado(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    account_id = await _create_account(admin_client, csrf, "escritor.nombre", [])
    await _create_well(container, admin_client, csrf, "W-EDIT-1", account_id)
    linked = await _linked_reader(
        container, admin_client, csrf, account_id, "lector.nombre@example.mx"
    )
    linked_csrf = linked.cookies.get("sentinel_csrf") or ""

    response = await linked.patch(
        "/admin-api/v1/objects/well/W-EDIT-1",
        headers={"x-csrf-token": linked_csrf},
        json={"changes": {"name": "Pozo renombrado"}, "reason": "Nombre corregido por el equipo"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "Pozo renombrado"

    audit = await admin_client.get(
        "/admin-api/v1/audit-events", params={"action": "object.updated"}
    )
    assert audit.status_code == 200, audit.text
    assert any(item["object_uid"] == "W-EDIT-1" for item in audit.json()["items"])


async def test_campo_sensible_exige_motivo(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    account_id = await _create_account(admin_client, csrf, "escritor.sensible", [])
    await _create_well(container, admin_client, csrf, "W-EDIT-2", account_id)
    linked = await _linked_reader(
        container, admin_client, csrf, account_id, "lector.sensible@example.mx"
    )
    linked_csrf = linked.cookies.get("sentinel_csrf") or ""

    rejected = await linked.patch(
        "/admin-api/v1/objects/well/W-EDIT-2",
        headers={"x-csrf-token": linked_csrf},
        json={"changes": {"operator": "Nuevo operador"}},
    )
    assert rejected.status_code == 422, rejected.text

    accepted = await linked.patch(
        "/admin-api/v1/objects/well/W-EDIT-2",
        headers={"x-csrf-token": linked_csrf},
        json={
            "changes": {"operator": "Nuevo operador"},
            "reason": "Cambio de operador confirmado con el cliente",
        },
    )
    assert accepted.status_code == 200, accepted.text


async def test_lector_no_edita_objetos_fuera_de_su_alcance(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    owner = await _create_account(admin_client, csrf, "escritor.ajeno", [])
    await _create_well(container, admin_client, csrf, "W-EDIT-3", owner)
    other = await _create_account(admin_client, csrf, "escritor.otro", [])
    linked = await _linked_reader(container, admin_client, csrf, other, "lector.ajeno@example.mx")
    linked_csrf = linked.cookies.get("sentinel_csrf") or ""

    response = await linked.patch(
        "/admin-api/v1/objects/well/W-EDIT-3",
        headers={"x-csrf-token": linked_csrf},
        json={"changes": {"name": "Intento ajeno"}, "reason": "Intento de prueba fuera de alcance"},
    )
    assert response.status_code == 404, response.text


async def test_lector_crea_pozo_dueno_su_cuenta_y_queda_en_su_alcance(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    account_id = await _create_account(admin_client, csrf, "escritor.alta", [])
    linked = await _linked_reader(
        container, admin_client, csrf, account_id, "lector.alta@example.mx"
    )
    linked_csrf = linked.cookies.get("sentinel_csrf") or ""

    created = await linked.post(
        "/admin-api/v1/objects/well/scoped",
        headers={"x-csrf-token": linked_csrf},
        json={
            "uid": "W-ALTA-1",
            "name": "Pozo de la revisora",
            "details": {"timeZone": "-06:00"},
            "reason": "Alta del pozo de la campaña de diciembre",
        },
    )
    assert created.status_code == 201, created.text
    assert created.json()["owner_id"] == account_id

    visible = await linked.get("/admin-api/v1/objects/well/W-ALTA-1")
    assert visible.status_code == 200, visible.text

    audit = await admin_client.get(
        "/admin-api/v1/audit-events", params={"action": "object.created"}
    )
    event = next(item for item in audit.json()["items"] if item["object_uid"] == "W-ALTA-1")
    assert event["details"]["owner_id"] == account_id
    assert event["actor_name"] == "lector.alta@example.mx"


async def test_lector_no_crea_pozo_lateral_en_pozo_ajeno(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    owner = await _create_account(admin_client, csrf, "escritor.pozo.ajeno", [])
    await _create_well(container, admin_client, csrf, "W-AJENO-1", owner)
    other = await _create_account(admin_client, csrf, "escritor.pozo.propio", [])
    linked = await _linked_reader(container, admin_client, csrf, other, "lector.lateral@example.mx")
    linked_csrf = linked.cookies.get("sentinel_csrf") or ""

    response = await linked.post(
        "/admin-api/v1/objects/wellbore/scoped",
        headers={"x-csrf-token": linked_csrf},
        json={
            "uid": "WB-AJENO-1",
            "uid_well": "W-AJENO-1",
            "name": "Lateral ajeno",
            "reason": "Intento de alta en pozo ajeno",
        },
    )
    assert response.status_code == 404, response.text


async def test_lector_no_usa_el_alta_de_administrador(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    account_id = await _create_account(admin_client, csrf, "escritor.sin.alta", [])
    linked = await _linked_reader(
        container, admin_client, csrf, account_id, "lector.sinalta@example.mx"
    )
    linked_csrf = linked.cookies.get("sentinel_csrf") or ""

    response = await linked.post(
        "/admin-api/v1/objects/well",
        headers={"x-csrf-token": linked_csrf},
        json={"uid": "W-NO-1", "name": "No", "owner_id": account_id},
    )
    assert response.status_code == 403, response.text


async def test_lector_borra_pozo_de_su_cuenta_y_queda_auditado(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    account_id = await _create_account(admin_client, csrf, "escritor.borrado", [])
    await _create_well(container, admin_client, csrf, "W-DEL-1", account_id)
    linked = await _linked_reader(
        container, admin_client, csrf, account_id, "lector.borrado@example.mx"
    )
    linked_csrf = linked.cookies.get("sentinel_csrf") or ""

    response = await linked.post(
        "/admin-api/v1/objects/well/W-DEL-1/delete",
        headers={"x-csrf-token": linked_csrf},
        json={"reason": "Pozo duplicado del alta", "confirmation": "W-DEL-1"},
    )
    assert response.status_code == 200, response.text

    gone = await admin_client.get(
        "/admin-api/v1/objects/well/W-DEL-1", params={"owner": account_id}
    )
    assert gone.status_code == 404, gone.text

    audit = await admin_client.get(
        "/admin-api/v1/audit-events", params={"action": "object.deleted"}
    )
    assert audit.status_code == 200, audit.text
    entries = [item for item in audit.json()["items"] if item["object_uid"] == "W-DEL-1"]
    assert entries and entries[0]["details"]["owner_id"] == account_id


async def test_lector_no_borra_pozo_ajeno(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    owner = await _create_account(admin_client, csrf, "escritor.borrado.ajeno", [])
    await _create_well(container, admin_client, csrf, "W-DEL-2", owner)
    other = await _create_account(admin_client, csrf, "escritor.borrado.otro", [])
    linked = await _linked_reader(
        container, admin_client, csrf, other, "lector.borrado.ajeno@example.mx"
    )
    linked_csrf = linked.cookies.get("sentinel_csrf") or ""

    response = await linked.post(
        "/admin-api/v1/objects/well/W-DEL-2/delete",
        headers={"x-csrf-token": linked_csrf},
        json={"reason": "Intento fuera de alcance", "confirmation": "W-DEL-2"},
    )
    assert response.status_code == 404, response.text

    still = await admin_client.get("/admin-api/v1/objects/well/W-DEL-2", params={"owner": owner})
    assert still.status_code == 200, still.text


async def test_borrado_exige_escribir_el_uid(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    account_id = await _create_account(admin_client, csrf, "escritor.uid", [])
    await _create_well(container, admin_client, csrf, "W-DEL-3", account_id)
    linked = await _linked_reader(
        container, admin_client, csrf, account_id, "lector.uid@example.mx"
    )
    linked_csrf = linked.cookies.get("sentinel_csrf") or ""

    response = await linked.post(
        "/admin-api/v1/objects/well/W-DEL-3/delete",
        headers={"x-csrf-token": linked_csrf},
        json={"reason": "Confirmación incorrecta", "confirmation": "otro-uid"},
    )
    assert response.status_code == 422, response.text


async def test_cambio_de_credencial_avisa_al_lector_sin_revelarla(
    container: Container, admin_client: AsyncClient, csrf: str
) -> None:
    account_id = await _create_account(admin_client, csrf, "escritor.credencial", [])
    await _linked_reader(container, admin_client, csrf, account_id, "lector.credencial@example.mx")

    secret = "Tinta-Verde-Nube-Rota-2026"
    rotated = await admin_client.post(
        f"/admin-api/v1/service-accounts/{account_id}/rotate-credential",
        headers={"x-csrf-token": csrf},
        json={"credential": secret},
    )
    assert rotated.status_code == 200, rotated.text

    outbox = await admin_client.get(
        "/admin-api/v1/mail-outbox", params={"kind": "credential_rotated"}
    )
    assert outbox.status_code == 200, outbox.text
    destino = "lector.credencial@example.mx"
    mails = [item for item in outbox.json()["items"] if item["recipient"] == destino]
    assert mails, outbox.text
    assert "escritor.credencial" in mails[0]["subject"]
    assert secret not in str(outbox.json())
