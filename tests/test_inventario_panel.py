"""Inventario del panel: búsqueda con filtros, resumen de un objeto y alta con datos opcionales."""

from __future__ import annotations

import pytest
from httpx import AsyncClient

from tests.test_propiedad_objetos import _account, _add_well_and_wellbore

pytestmark = pytest.mark.integration

API = "/admin-api/v1"


async def _list(client: AsyncClient, **params: str) -> list[dict]:
    response = await client.get(f"{API}/objects", params=params)
    assert response.status_code == 200, response.text
    return response.json()


async def _create(client: AsyncClient, csrf: str, kind: str, payload: dict):
    return await client.post(
        f"{API}/objects/{kind}", headers={"x-csrf-token": csrf}, json=payload
    )


async def test_filtros_por_texto_cuenta_y_todos_los_tipos(
    admin_client: AsyncClient, csrf: str
) -> None:
    id_a, secret_a = await _account(admin_client, csrf, "inventario.a")
    id_b, _ = await _account(admin_client, csrf, "inventario.b")
    await _add_well_and_wellbore(admin_client, "inventario.a", secret_a)
    created = await _create(
        admin_client, csrf, "well", {"uid": "Norte-7", "name": "Campo Norte 7", "owner_id": id_b}
    )
    assert created.status_code == 201, created.text

    # Texto parcial, sin distinguir mayúsculas, en uid o nombre.
    assert [item["uid"] for item in await _list(admin_client, objectType="well", q="norte")] == [
        "Norte-7"
    ]
    assert [item["uid"] for item in await _list(admin_client, objectType="well", q="ELL ON")] == [
        "w-1"
    ]
    # Comodines de LIKE se tratan como texto.
    assert await _list(admin_client, objectType="well", q="%") == []

    # Por cuenta dueña.
    only_b = await _list(admin_client, objectType="well", owner=id_b)
    assert {item["owner_id"] for item in only_b} == {id_b}
    only_a = await _list(admin_client, objectType="all", owner=id_a)
    assert {(item["object_type"], item["uid"]) for item in only_a} == {
        ("well", "w-1"),
        ("wellbore", "wb-1"),
    }
    assert await _list(admin_client, objectType="well", owner="none") == []

    # Todos los tipos, del cambio más reciente al más antiguo.
    everything = await _list(admin_client, objectType="all")
    changes = [item["changed_at"] for item in everything]
    assert changes == sorted(changes, reverse=True)
    assert {item["object_type"] for item in everything} >= {"well", "wellbore"}

    assert await _list(admin_client, objectType="well", growing="true") == []


async def test_cuentas_duenas_visibles_con_solo_lectura_de_objetos(
    admin_client: AsyncClient, csrf: str
) -> None:
    await _account(admin_client, csrf, "duena.listada")
    owners = await admin_client.get(f"{API}/objects/owners")
    assert owners.status_code == 200, owners.text
    names = [item["name"] for item in owners.json()]
    assert "duena.listada" in names
    assert set(owners.json()[0]) == {"id", "name", "enabled"}


async def test_resumen_incluye_padres_dependientes_y_datos(
    admin_client: AsyncClient, csrf: str
) -> None:
    _, secret = await _account(admin_client, csrf, "resumen.cuenta")
    await _add_well_and_wellbore(admin_client, "resumen.cuenta", secret)

    well = await admin_client.get(f"{API}/objects/well/w-1/overview")
    assert well.status_code == 200, well.text
    body = well.json()
    assert body["object"]["uid"] == "w-1"
    assert [(child["object_type"], child["uid"]) for child in body["children"]] == [
        ("wellbore", "wb-1")
    ]
    assert body["facts"]["timeZone"] == "-06:00"
    assert body["facts"]["numGovt"] == "GOV-1"
    assert body["well"] is None

    wellbore = await admin_client.get(
        f"{API}/objects/wellbore/wb-1/overview", params={"uid_well": "w-1"}
    )
    assert wellbore.status_code == 200, wellbore.text
    assert wellbore.json()["well"] == {"uid": "w-1", "name": "Well One"}
    assert wellbore.json()["children"] == []

    missing = await admin_client.get(f"{API}/objects/well/no-existe/overview")
    assert missing.status_code == 404


async def test_alta_con_datos_opcionales(admin_client: AsyncClient, csrf: str) -> None:
    owner_id, _ = await _account(admin_client, csrf, "alta.detallada")

    without_zone = await _create(
        admin_client,
        csrf,
        "well",
        {"name": "Sin zona", "owner_id": owner_id, "details": {"field": "Cantarell"}},
    )
    assert without_zone.status_code == 422, without_zone.text
    assert "zona horaria" in without_zone.text

    well = await _create(
        admin_client,
        csrf,
        "well",
        {
            "uid": "detallado-1",
            "name": "Pozo detallado",
            "owner_id": owner_id,
            "details": {
                "statusWell": "drilling",
                "field": "Cantarell",
                "timeZone": "-06:00",
                "operator": "Operadora",
            },
        },
    )
    assert well.status_code == 201, well.text
    facts = (await admin_client.get(f"{API}/objects/well/detallado-1/overview")).json()["facts"]
    assert facts["field"] == "Cantarell"
    assert facts["statusWell"] == "drilling"
    assert facts["timeZone"] == "-06:00"

    wellbore = await _create(
        admin_client,
        csrf,
        "wellbore",
        {
            "uid": "detallado-wb",
            "name": "Lateral detallado",
            "uid_well": "detallado-1",
            "owner_id": owner_id,
            "details": {"typeWellbore": "sidetrack", "shape": "horizontal", "number": "2"},
        },
    )
    assert wellbore.status_code == 201, wellbore.text
    wb_facts = (
        await admin_client.get(
            f"{API}/objects/wellbore/detallado-wb/overview", params={"uid_well": "detallado-1"}
        )
    ).json()["facts"]
    assert wb_facts["typeWellbore"] == "sidetrack"
    assert wb_facts["shape"] == "horizontal"

    bad_value = await _create(
        admin_client,
        csrf,
        "wellbore",
        {
            "name": "Forma inválida",
            "uid_well": "detallado-1",
            "owner_id": owner_id,
            "details": {"shape": "espiral"},
        },
    )
    assert bad_value.status_code == 422, bad_value.text

    unknown = await _create(
        admin_client,
        csrf,
        "well",
        {"name": "Campo extraño", "owner_id": owner_id, "details": {"customData": "x"}},
    )
    assert unknown.status_code == 422, unknown.text
