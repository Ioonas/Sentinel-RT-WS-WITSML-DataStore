"""Eliminar una cuenta de servicio: siempre pide la contraseña y libera sus objetos."""

from __future__ import annotations

from datetime import timedelta

import pytest
from httpx import AsyncClient

from sentinel.bootstrap.retention import purge_archived_service_accounts
from tests.conftest import ADMIN_PASSWORD
from tests.test_propiedad_objetos import _account, _add_well_and_wellbore, _call

pytestmark = pytest.mark.integration

API = "/admin-api/v1"


async def _delete(client: AsyncClient, csrf: str, account_id: str, password: str):
    return await client.request(
        "DELETE",
        f"{API}/service-accounts/{account_id}",
        headers={"x-csrf-token": csrf},
        json={"password": password},
    )


async def _account_ids(client: AsyncClient) -> set[str]:
    listed = await client.get(f"{API}/service-accounts", params={"include_archived": "true"})
    return {item["id"] for item in listed.json()}


async def test_contrasena_incorrecta_no_elimina_y_queda_auditada(
    admin_client: AsyncClient, csrf: str
) -> None:
    account_id, _ = await _account(admin_client, csrf, "borrar.mal")
    response = await _delete(admin_client, csrf, account_id, "no-es-la-clave")
    assert response.status_code == 401, response.text
    assert account_id in await _account_ids(admin_client)

    events = await admin_client.get(
        f"{API}/audit-events", params={"action": "service-account.delete.reauth-failed"}
    )
    assert events.status_code == 200, events.text
    assert [item["object_uid"] for item in events.json()["items"]] == [account_id]


async def test_sin_contrasena_rechaza_aunque_la_sesion_sea_reciente(
    admin_client: AsyncClient, csrf: str
) -> None:
    account_id, _ = await _account(admin_client, csrf, "borrar.vacio")
    response = await admin_client.request(
        "DELETE", f"{API}/service-accounts/{account_id}", headers={"x-csrf-token": csrf}
    )
    assert response.status_code == 422, response.text
    assert account_id in await _account_ids(admin_client)


async def test_eliminar_libera_objetos_y_corta_la_credencial(
    admin_client: AsyncClient, csrf: str
) -> None:
    account_id, secret = await _account(admin_client, csrf, "borrar.datos")
    await _add_well_and_wellbore(admin_client, "borrar.datos", secret)

    impact = await admin_client.get(f"{API}/service-accounts/{account_id}/deletion-impact")
    assert impact.status_code == 200, impact.text
    assert impact.json() == {"name": "borrar.datos", "owned_objects": 2, "linked_users": []}

    response = await _delete(admin_client, csrf, account_id, ADMIN_PASSWORD)
    assert response.status_code == 200, response.text
    assert response.json() == {"name": "borrar.datos", "released_objects": 2}
    assert account_id not in await _account_ids(admin_client)

    unassigned = await admin_client.get(
        f"{API}/objects", params={"objectType": "all", "owner": "none"}
    )
    assert {(item["object_type"], item["uid"]) for item in unassigned.json()} == {
        ("well", "w-1"),
        ("wellbore", "wb-1"),
    }

    rejected = await _call(admin_client, "borrar.datos", secret, "WMLS_GetVersion", {})
    assert rejected.status_code == 401

    again = await _delete(admin_client, csrf, account_id, ADMIN_PASSWORD)
    assert again.status_code == 404


async def test_personas_vinculadas_bloquean_la_eliminacion(
    container, admin_client: AsyncClient, csrf: str
) -> None:
    account_id, _ = await _account(admin_client, csrf, "borrar.vinculada")
    async with container.request() as services:
        admin = await services.repos.identities.get_admin_user_by_email("admin@example.com")
        admin.linked_service_account_id = account_id
        await services.repos.identities.save_admin_user(admin)

    impact = await admin_client.get(f"{API}/service-accounts/{account_id}/deletion-impact")
    assert impact.json()["linked_users"] == ["Administrador"]

    response = await _delete(admin_client, csrf, account_id, ADMIN_PASSWORD)
    assert response.status_code == 409, response.text
    assert "Administrador" in response.text
    assert account_id in await _account_ids(admin_client)


async def test_purga_de_archivadas_antiguas_libera_objetos(
    container, admin_client: AsyncClient, csrf: str
) -> None:
    """Las cuentas archivadas en versiones anteriores se limpian liberando sus objetos."""
    account_id, secret = await _account(admin_client, csrf, "borrar.antigua")
    await _add_well_and_wellbore(admin_client, "borrar.antigua", secret)
    async with container.request() as services:
        account = await services.repos.identities.get_service_account(account_id)
        account.archived_at = container.clock.now() - timedelta(days=4)
        account.enabled = False
        await services.repos.identities.save_service_account(account)

    assert await purge_archived_service_accounts(container) == 1
    assert account_id not in await _account_ids(admin_client)
    purged = await admin_client.get(
        f"{API}/audit-events", params={"action": "service-account.purged"}
    )
    assert purged.status_code == 200, purged.text
    entry = next(item for item in purged.json()["items"] if item["object_uid"] == account_id)
    assert entry["channel"] == "system"
    assert entry["actor_name"] == "Retención de cuentas archivadas"
    assert entry["details"]["service"] == "Retención de cuentas archivadas"
    unassigned = await admin_client.get(
        f"{API}/objects", params={"objectType": "all", "owner": "none"}
    )
    assert len(unassigned.json()) == 2
