"""Auditoría WMLS detallada y exportación por cuenta."""

from __future__ import annotations

import csv
import io
import json

import pytest
from httpx import AsyncClient

from sentinel.witsml_application.audit_details import request_identifiers
from tests.test_wmls_soap import WELL, create_writer, result, soap

pytestmark = pytest.mark.integration


def test_request_identifiers_reads_only_ids() -> None:
    xml = (
        '<logs xmlns="http://www.witsml.org/schemas/1series" version="1.4.1.1">'
        '<log uidWell="w-1" uidWellbore="wb-1" uid="log-1"><logData>'
        "<data>1,2</data></logData></log>"
        '<log uidWell="w-1" uidWellbore="wb-1" uid="log-2"/></logs>'
    )
    found = request_identifiers(xml)
    assert found["uids"] == ["log-1", "log-2"]
    assert found["uid_well"] == "w-1"
    assert found["uid_wellbore"] == "wb-1"
    assert found["objects_in_request"] == 2


def test_request_identifiers_tolerates_bad_xml() -> None:
    assert request_identifiers("<wells><well uid='x'>") == {
        "objects_in_request": 1,
        "uids": ["x"],
    }
    assert request_identifiers("no es xml") == {}
    assert request_identifiers(None) == {}


async def _events(client: AsyncClient, **params: str) -> list[dict]:
    response = await client.get("/admin-api/v1/audit-events", params={"limit": "50", **params})
    assert response.status_code == 200, response.text
    return response.json()["items"]


async def test_wmls_events_record_uid_code_and_reason(
    admin_client: AsyncClient, csrf: str
) -> None:
    secret = await create_writer(admin_client, csrf)
    added = await soap(
        admin_client, "WMLS_AddToStore", secret, {"WMLtypeIn": "well", "XMLin": WELL}
    )
    assert result(added) == 1

    # Borrado en cascada denegado: el motivo debe quedar en la auditoría.
    plain = await admin_client.post(
        "/admin-api/v1/service-accounts",
        headers={"x-csrf-token": csrf},
        json={
            "name": "acme.plain",
            "role": "writer",
            "grants": [{"object_type": "*", "action": "delete"}],
        },
    )
    assert plain.status_code == 201, plain.text
    denied = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        plain.json()["credential"]["secret"],
        {
            "WMLtypeIn": "well",
            "QueryIn": WELL,
            "OptionsIn": "cascadedDelete=true",
        },
        username="acme.plain",
    )
    assert result(denied) == -414

    add_event = (await _events(admin_client, action="wmls.AddToStore.well"))[0]
    assert add_event["object_uid"] == "w-1"
    assert add_event["details"]["operation"] == "AddToStore"
    assert add_event["details"]["wmls_code"] == 1
    assert "xml" not in json.dumps(add_event["details"]).lower().replace("xmlns", "")

    denied_event = (await _events(admin_client, actor="acme.plain"))[0]
    assert denied_event["result"] == "denied"
    assert denied_event["object_uid"] == "w-1"
    assert denied_event["details"]["wmls_code"] == -414
    assert denied_event["details"]["options"] == "cascadedDelete=true"
    # El mensaje conserva solo lo que agrega el servidor, sin repetir la descripción.
    assert denied_event["details"]["message"].startswith("La cuenta 'acme.plain'")
    assert denied_event["details"]["wmls_description"].startswith("In the server configuration")


async def test_get_records_objects_returned(admin_client: AsyncClient, csrf: str) -> None:
    secret = await create_writer(admin_client, csrf)
    await soap(admin_client, "WMLS_AddToStore", secret, {"WMLtypeIn": "well", "XMLin": WELL})
    query = '<wells xmlns="http://www.witsml.org/schemas/1series" version="1.4.1.1"><well/></wells>'
    got = await soap(
        admin_client,
        "WMLS_GetFromStore",
        secret,
        {"WMLtypeIn": "well", "QueryIn": query, "OptionsIn": "returnElements=id-only"},
    )
    assert result(got) == 1
    event = (await _events(admin_client, action="wmls.GetFromStore.well"))[0]
    assert event["details"]["objects_returned"] == 1
    assert event["details"]["options"] == "returnElements=id-only"


async def test_export_json_and_csv_for_one_account(
    admin_client: AsyncClient, csrf: str
) -> None:
    secret = await create_writer(admin_client, csrf)
    await soap(admin_client, "WMLS_AddToStore", secret, {"WMLtypeIn": "well", "XMLin": WELL})
    await soap(admin_client, "WMLS_AddToStore", secret, {"WMLtypeIn": "well", "XMLin": WELL})

    actors = await admin_client.get("/admin-api/v1/audit-events/actors")
    assert actors.status_code == 200, actors.text
    names = {item["actor_name"] for item in actors.json()}
    assert "acme.writer" in names

    exported = await admin_client.get(
        "/admin-api/v1/audit-events/export",
        params={"format": "json", "actor": "acme.writer"},
    )
    assert exported.status_code == 200, exported.text
    assert "attachment" in exported.headers["content-disposition"]
    assert "auditoria_acme.writer_" in exported.headers["content-disposition"]
    document = exported.json()
    assert document["format"] == "sentinel-audit-export"
    assert document["filters"] == {"actor": "acme.writer"}
    assert document["truncated"] is False
    events = document["events"]
    assert {event["actor_name"] for event in events} == {"acme.writer"}
    # Orden cronológico: el alta exitosa va antes del duplicado rechazado.
    assert [event["result"] for event in events] == ["success", "error"]
    summary = document["summary"]
    assert summary["total_events"] == 2
    assert summary["by_result"] == {"success": 1, "error": 1}
    assert summary["denied_or_error_reasons"][0]["wmls_code"] == -405

    exported_csv = await admin_client.get(
        "/admin-api/v1/audit-events/export",
        params={
            "format": "csv",
            "actor": "acme.writer",
            "tz": "America/Mexico_City",
            "utc_offset": "-360",
        },
    )
    assert exported_csv.status_code == 200, exported_csv.text
    text = exported_csv.content.decode("utf-8")
    assert text.startswith("﻿")
    rows = list(csv.reader(io.StringIO(text.lstrip("﻿"))))
    assert rows[0][0] == "Fecha y hora (UTC−06:00)"
    assert rows[0][1] == "Cuenta"
    assert len(rows) == 3
    assert rows[1][3] == "Alta (AddToStore)"
    assert rows[1][9] == "Éxito"
    assert rows[2][9] == "Error"

    # La exportación misma queda auditada.
    exported_events = await _events(admin_client, action="audit.exported")
    assert len(exported_events) == 2


async def test_csv_neutralizes_formulas_in_uids(admin_client: AsyncClient, csrf: str) -> None:
    secret = await create_writer(admin_client, csrf)
    query = (
        '<wells xmlns="http://www.witsml.org/schemas/1series" version="1.4.1.1">'
        '<well uid="=HYPERLINK(1)"/></wells>'
    )
    await soap(admin_client, "WMLS_GetFromStore", secret, {"WMLtypeIn": "well", "QueryIn": query})
    exported = await admin_client.get(
        "/admin-api/v1/audit-events/export",
        params={"format": "csv", "actor": "acme.writer"},
    )
    rows = list(csv.reader(io.StringIO(exported.content.decode("utf-8").lstrip("﻿"))))
    assert rows[1][6] == "'=HYPERLINK(1)"
    assert rows[1][10] in {"1", "-409", "-414", "-406"}  # el código no se altera


async def test_export_requires_audit_permission(client: AsyncClient) -> None:
    response = await client.get("/admin-api/v1/audit-events/export", params={"format": "json"})
    assert response.status_code == 401


async def test_after_id_returns_only_newer_events(admin_client: AsyncClient, csrf: str) -> None:
    secret = await create_writer(admin_client, csrf)
    await soap(admin_client, "WMLS_GetFromStore", secret, {"WMLtypeIn": "well", "QueryIn": WELL})
    newest = (await _events(admin_client))[0]["id"]

    unchanged = await _events(admin_client, after_id=str(newest))
    assert unchanged == []

    await soap(admin_client, "WMLS_GetFromStore", secret, {"WMLtypeIn": "well", "QueryIn": WELL})
    fresh = await _events(admin_client, after_id=str(newest), action="wmls.GetFromStore.well")
    assert len(fresh) == 1
    assert fresh[0]["id"] > newest
