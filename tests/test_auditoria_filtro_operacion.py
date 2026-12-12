"""Filtro de auditoría por operación y lista de acciones para el panel."""

from __future__ import annotations

import pytest
from httpx import AsyncClient

from tests.test_wmls_soap import WELL, create_writer, result, soap

pytestmark = pytest.mark.integration

WELLBORE = (
    '<wellbores xmlns="http://www.witsml.org/schemas/1series" version="1.4.1.1">'
    '<wellbore uid="wb-1" uidWell="w-1"><nameWell>Well One</nameWell>'
    "<name>Sondeo</name></wellbore></wellbores>"
)


async def _actions(client: AsyncClient, action: str) -> list[str]:
    response = await client.get(
        "/admin-api/v1/audit-events", params={"limit": "50", "action": action}
    )
    assert response.status_code == 200, response.text
    return [item["action"] for item in response.json()["items"]]


async def test_operacion_abarca_todos_los_tipos(admin_client: AsyncClient, csrf: str) -> None:
    secret = await create_writer(admin_client, csrf)
    for wml_type, xml in (("well", WELL), ("wellbore", WELLBORE)):
        added = await soap(
            admin_client, "WMLS_AddToStore", secret, {"WMLtypeIn": wml_type, "XMLin": xml}
        )
        assert result(added) == 1

    # Solo la operación: ambos tipos.
    assert sorted(await _actions(admin_client, "wmls.AddToStore")) == [
        "wmls.AddToStore.well",
        "wmls.AddToStore.wellbore",
    ]
    # La acción completa sigue filtrando un solo tipo.
    assert await _actions(admin_client, "wmls.AddToStore.well") == ["wmls.AddToStore.well"]
    # Un prefijo que no termina en un punto no coincide con otra acción.
    assert await _actions(admin_client, "wmls.AddTo") == []
    # Los comodines de LIKE no se interpretan.
    assert await _actions(admin_client, "wmls.%") == []
    assert await _actions(admin_client, "wmls_AddToStore") == []

    listed = await admin_client.get("/admin-api/v1/audit-events/actions")
    assert listed.status_code == 200, listed.text
    counts = {item["action"]: item["events"] for item in listed.json()}
    assert counts["wmls.AddToStore.well"] == 1
    assert counts["wmls.AddToStore.wellbore"] == 1


async def test_filtro_por_tipo_de_identidad(admin_client: AsyncClient, csrf: str) -> None:
    secret = await create_writer(admin_client, csrf)
    added = await soap(
        admin_client, "WMLS_AddToStore", secret, {"WMLtypeIn": "well", "XMLin": WELL}
    )
    assert result(added) == 1

    async def channels(kind: str) -> set[str]:
        response = await admin_client.get(
            "/admin-api/v1/audit-events", params={"limit": "200", "identity_kind": kind}
        )
        assert response.status_code == 200, response.text
        return {item["channel"] for item in response.json()["items"]}

    # La persona del panel creó la cuenta; la cuenta de servicio dio de alta el pozo.
    assert await channels("human") == {"admin"}
    assert await channels("service") == {"wmls"}
    assert await channels("system") <= {"system", "mail"}

    rejected = await admin_client.get(
        "/admin-api/v1/audit-events", params={"identity_kind": "robot"}
    )
    assert rejected.status_code == 422

    exported = await admin_client.get(
        "/admin-api/v1/audit-events/export",
        params={"format": "json", "identity_kind": "service"},
    )
    assert exported.status_code == 200, exported.text
    body = exported.json()
    assert body["filters"]["identity_kind"] == "service"
    assert body["events"] and {event["channel"] for event in body["events"]} == {"wmls"}
