"""El panel distingue objetos con el mismo uid en cuentas distintas.

Cada cuenta de servicio tiene su propio espacio de uids, así que el panel (que ve todas
las cuentas) debe indicar siempre de qué cuenta es el objeto que consulta, borra o mueve.
Sin la cuenta, si el uid es ambiguo, la API responde 409 en vez de elegir uno al azar.
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient

from tests.conftest import ADMIN_PASSWORD
from tests.test_propiedad_objetos import _account, _add_well_and_wellbore, _count

pytestmark = pytest.mark.integration

API = "/admin-api/v1"


async def _two_accounts(client: AsyncClient, csrf: str, prefix: str):
    id_a, secret_a = await _account(client, csrf, f"{prefix}.a")
    id_b, secret_b = await _account(client, csrf, f"{prefix}.b")
    await _add_well_and_wellbore(client, f"{prefix}.a", secret_a)
    await _add_well_and_wellbore(client, f"{prefix}.b", secret_b)
    return (id_a, secret_a), (id_b, secret_b)


async def test_detalle_devuelve_el_objeto_de_la_cuenta_indicada(
    admin_client: AsyncClient, csrf: str
) -> None:
    (id_a, _), (id_b, _) = await _two_accounts(admin_client, csrf, "detalle")

    for owner in (id_a, id_b):
        got = await admin_client.get(
            f"{API}/objects/wellbore/wb-1", params={"uid_well": "w-1", "owner": owner}
        )
        assert got.status_code == 200, got.text
        assert got.json()["owner_id"] == owner

        overview = await admin_client.get(
            f"{API}/objects/well/w-1/overview", params={"owner": owner}
        )
        assert overview.status_code == 200, overview.text
        body = overview.json()
        assert body["object"]["owner_id"] == owner
        assert [child["owner_id"] for child in body["children"]] == [owner]


async def test_sin_cuenta_y_uid_ambiguo_responde_409(admin_client: AsyncClient, csrf: str) -> None:
    await _two_accounts(admin_client, csrf, "ambiguo")
    got = await admin_client.get(f"{API}/objects/well/w-1/overview")
    assert got.status_code == 409, got.text


async def test_eliminar_solo_borra_el_objeto_de_la_cuenta_indicada(
    admin_client: AsyncClient, csrf: str
) -> None:
    (_, secret_a), (id_b, secret_b) = await _two_accounts(admin_client, csrf, "borrado")

    for object_type, uid, params in (
        ("wellbore", "wb-1", {"uid_well": "w-1", "owner": id_b}),
        ("well", "w-1", {"owner": id_b}),
    ):
        deleted = await admin_client.post(
            f"{API}/objects/{object_type}/{uid}/delete",
            params=params,
            headers={"x-csrf-token": csrf},
            json={"reason": "Prueba de borrado", "confirmation": uid},
        )
        assert deleted.status_code == 200, deleted.text

    assert await _count(admin_client, "borrado.b", secret_b, "well") == 0
    assert await _count(admin_client, "borrado.a", secret_a, "well") == 1
    assert await _count(admin_client, "borrado.a", secret_a, "wellbore") == 1


async def test_cambiar_duena_mueve_solo_el_objeto_de_la_cuenta_origen(
    admin_client: AsyncClient, csrf: str
) -> None:
    (id_a, secret_a), (_, secret_b) = await _two_accounts(admin_client, csrf, "mover")
    id_c, secret_c = await _account(admin_client, csrf, "mover.c")

    moved = await admin_client.post(
        f"{API}/objects/well/owner",
        headers={"x-csrf-token": csrf},
        json={"uid": "w-1", "current_owner": id_a, "owner_id": id_c},
    )
    assert moved.status_code == 200, moved.text
    assert moved.json()["owner_id"] == id_c

    assert await _count(admin_client, "mover.c", secret_c, "wellbore") == 1
    assert await _count(admin_client, "mover.a", secret_a, "well") == 0
    assert await _count(admin_client, "mover.b", secret_b, "well") == 1


async def test_objeto_sin_asignar_se_consulta_con_owner_none(
    admin_client: AsyncClient, csrf: str
) -> None:
    (id_a, _), (id_b, _) = await _two_accounts(admin_client, csrf, "libre")
    released = await admin_client.request(
        "DELETE",
        f"{API}/service-accounts/{id_a}",
        headers={"x-csrf-token": csrf},
        json={"password": ADMIN_PASSWORD},
    )
    assert released.status_code == 200, released.text

    got = await admin_client.get(f"{API}/objects/well/w-1", params={"owner": "none"})
    assert got.status_code == 200, got.text
    assert got.json()["owner_id"] is None

    other = await admin_client.get(f"{API}/objects/well/w-1", params={"owner": id_b})
    assert other.json()["owner_id"] == id_b
