"""Filtros de la auditoría: cada combinación devuelve lo mismo que un filtro de referencia."""

from __future__ import annotations

import itertools
from datetime import UTC, datetime, timedelta

from httpx import AsyncClient
from sqlalchemy import insert

from sentinel.audit_config.domain import IDENTITY_KIND_CHANNELS
from sentinel.persistence.tables import AuditEventRow
from tests.test_defectos_cliente import _add, _log, _setup
from tests.test_wmls_soap import result, soap

API = "/admin-api/v1/audit-events"
WELL_QUERY = (
    '<wells xmlns="http://www.witsml.org/schemas/1series" version="1.4.1.1">'
    '<well uid="w-1"/></wells>'
)
KEYS = (
    "identity_kind",
    "actor",
    "action",
    "object_type",
    "object_uid",
    "result",
    "correlation_id",
    "start",
    "end",
)


async def _seed(admin_client: AsyncClient, csrf: str, container) -> None:
    secret = await _setup(admin_client, csrf)
    await _add(admin_client, secret, "log", _log("log-1", [0, 1]))
    # Un error WMLS (XML inválido) y una consulta.
    await soap(
        admin_client,
        "WMLS_AddToStore",
        secret,
        {"WMLtypeIn": "log", "XMLin": "<x/>", "OptionsIn": ""},
    )
    await soap(
        admin_client,
        "WMLS_GetFromStore",
        secret,
        {
            "WMLtypeIn": "well",
            "QueryIn": WELL_QUERY,
            "OptionsIn": "returnElements=id-only",
        },
    )
    old = datetime.now(UTC) - timedelta(days=3)
    rows = [
        dict(
            occurred_at=old,
            actor_name="sistema",
            channel="system",
            action="system.retention.purge",
            object_type=None,
            object_uid=None,
            result="success",
            correlation_id="corr-sys",
            details={},
        ),
        dict(
            occurred_at=old,
            actor_name="sistema",
            channel="mail",
            action="mail.send",
            object_type=None,
            object_uid=None,
            result="error",
            correlation_id="corr-mail",
            details={},
        ),
        dict(
            occurred_at=old + timedelta(hours=1),
            actor_name="lector-svc",
            channel="wmls",
            action="wmls.DeleteFromStore.well",
            object_type="well",
            object_uid="w-1",
            result="denied",
            correlation_id="corr-den",
            details={"wmls_code": -414},
        ),
    ]
    async with container.engine.begin() as connection:
        await connection.execute(insert(AuditEventRow), rows)


async def _all(admin_client: AsyncClient, params: dict[str, str], limit: int = 200) -> list[dict]:
    items: list[dict] = []
    cursor = None
    while True:
        query = {**params, "limit": str(limit)}
        if cursor:
            query["cursor"] = str(cursor)
        response = await admin_client.get(API, params=query)
        assert response.status_code == 200, (params, response.text)
        page = response.json()
        items += page["items"]
        cursor = page["next_cursor"]
        if not cursor:
            return items


def _matches(event: dict, filters: dict[str, str]) -> bool:
    for key, value in filters.items():
        if key == "identity_kind":
            ok = event["channel"] in IDENTITY_KIND_CHANNELS[value]
        elif key == "action":
            ok = event["action"] == value or event["action"].startswith(value + ".")
        elif key == "start":
            ok = datetime.fromisoformat(event["occurred_at"]) >= datetime.fromisoformat(value)
        elif key == "end":
            ok = datetime.fromisoformat(event["occurred_at"]) <= datetime.fromisoformat(value)
        else:
            ok = event["actor_name" if key == "actor" else key] == value
        if not ok:
            return False
    return True


def _filters_from(event: dict) -> dict[str, str]:
    kind = next(k for k, channels in IDENTITY_KIND_CHANNELS.items() if event["channel"] in channels)
    at = datetime.fromisoformat(event["occurred_at"])
    action = event["action"]
    return {
        "identity_kind": kind,
        "actor": event["actor_name"],
        # La operación sin tipo de objeto, para probar también el prefijo.
        "action": action.rsplit(".", 1)[0] if action.startswith("wmls.") else action,
        "object_type": event["object_type"] or "",
        "object_uid": event["object_uid"] or "",
        "result": event["result"],
        "correlation_id": event["correlation_id"],
        "start": (at - timedelta(seconds=1)).isoformat(),
        "end": (at + timedelta(seconds=1)).isoformat(),
    }


async def test_todas_las_combinaciones_de_filtros(
    admin_client: AsyncClient, csrf: str, container
) -> None:
    await _seed(admin_client, csrf, container)
    everything = await _all(admin_client, {})
    channels = {event["channel"] for event in everything}
    results = {event["result"] for event in everything}
    assert {"admin", "wmls", "system", "mail"} <= channels
    assert {"success", "error", "denied"} <= results

    # Un evento de cada canal y resultado sirve de ancla para los valores de los filtros.
    anchors = {}
    for event in everything:
        anchors.setdefault((event["channel"], event["result"], event["object_type"]), event)

    checked = 0
    for anchor in anchors.values():
        values = {k: v for k, v in _filters_from(anchor).items() if v}
        for size in range(1, len(values) + 1):
            for keys in itertools.combinations(sorted(values), size):
                filters = {k: values[k] for k in keys}
                expected = [e["id"] for e in everything if _matches(e, filters)]
                got = [e["id"] for e in await _all(admin_client, filters, limit=3)]
                assert got == expected, (filters, got, expected)
                assert anchor["id"] in got, filters
                checked += 1
    assert checked > 500

    # Valores que no coinciden con nada devuelven una lista vacía y no un error.
    for key, value in (
        ("actor", "nadie"),
        ("object_uid", "no-existe"),
        ("correlation_id", "x"),
        ("action", "wmls.NoExiste"),
        ("result", "denied"),
    ):
        filters = {key: value, "identity_kind": "human"} if key == "result" else {key: value}
        assert [e["id"] for e in await _all(admin_client, filters)] == [
            e["id"] for e in everything if _matches(e, filters)
        ]


async def _wmls_events(admin_client: AsyncClient) -> list[dict]:
    return [e for e in await _all(admin_client, {"identity_kind": "service"})]


async def test_rechazos_wmls_quedan_en_la_auditoria(admin_client: AsyncClient, csrf: str) -> None:
    """Toda petición de almacén rechazada deja un evento, sea cual sea la capa que la rechaza."""
    secret = await _setup(admin_client, csrf)
    before = await _wmls_events(admin_client)
    cases = [
        # (operación, parámetros, acción esperada, código esperado)
        (
            "WMLS_AddToStore",
            {"WMLtypeIn": "log", "XMLin": "<x/>", "OptionsIn": ""},
            "wmls.AddToStore.log",
            None,
        ),
        (
            "WMLS_UpdateInStore",
            {"WMLtypeIn": "well", "XMLin": "<x/>", "OptionsIn": ""},
            "wmls.UpdateInStore.well",
            None,
        ),
        (
            "WMLS_DeleteFromStore",
            {"WMLtypeIn": "well", "QueryIn": "<x/>", "OptionsIn": ""},
            "wmls.DeleteFromStore.well",
            None,
        ),
        (
            "WMLS_GetFromStore",
            {"WMLtypeIn": "well", "QueryIn": "<x/>", "OptionsIn": ""},
            "wmls.GetFromStore.well",
            None,
        ),
        (
            "WMLS_GetFromStore",
            {"WMLtypeIn": "well", "QueryIn": WELL_QUERY, "OptionsIn": "opcionRara=1"},
            "wmls.GetFromStore.well",
            -440,
        ),
        (
            "WMLS_GetFromStore",
            {"WMLtypeIn": "well", "QueryIn": WELL_QUERY, "OptionsIn": "dataVersion=1.3.1.1"},
            "wmls.GetFromStore.well",
            None,
        ),
        (
            "WMLS_AddToStore",
            {"WMLtypeIn": "", "XMLin": "<x/>", "OptionsIn": ""},
            "wmls.AddToStore",
            None,
        ),
        (
            "WMLS_AddToStore",
            {"WMLtypeIn": "well", "XMLin": "", "OptionsIn": ""},
            "wmls.AddToStore.well",
            None,
        ),
    ]
    for operation, params, action, code in cases:
        response = await soap(admin_client, operation, secret, params)
        returned = result(response)
        assert returned < 0, (operation, params, response.text)
        events = [
            e for e in await _wmls_events(admin_client) if e["id"] not in {b["id"] for b in before}
        ]
        assert len(events) == 1, (operation, params, events)
        event = events[0]
        assert event["action"] == action, event
        assert event["result"] == "error", event
        assert event["details"]["wmls_code"] == returned, event
        if code is not None:
            assert returned == code
        before += events
