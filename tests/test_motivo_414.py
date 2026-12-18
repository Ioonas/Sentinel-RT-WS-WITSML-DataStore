"""El -414 dice por qué se niega: pozo fuera del alcance o permiso faltante.

El código de retorno no cambia; el mensaje (SuppMsgOut y auditoría) añade el motivo
para que el operador no tenga que deducirlo.
"""

from __future__ import annotations

from httpx import AsyncClient

from sentinel.identity_access.domain import Grant, Principal, PrincipalKind, WitsmlAction
from sentinel.witsml_application.domain.codes import WmlsCode
from tests.test_propiedad_objetos import WELLBORE, _add_well_and_wellbore, _call
from tests.test_wmls_soap import WELL, field, result

DENIED = int(WmlsCode.INSUFFICIENT_RIGHTS)


async def _create(
    client: AsyncClient, csrf: str, name: str, actions: list[str], well_scope: list[str] | None
) -> str:
    created = await client.post(
        "/admin-api/v1/service-accounts",
        headers={"x-csrf-token": csrf},
        json={
            "name": name,
            "role": "writer" if "write" in actions else "reader",
            "grants": [{"object_type": "*", "action": action} for action in actions],
            "well_scope": well_scope,
        },
    )
    assert created.status_code == 201, created.text
    return created.json()["credential"]["secret"]


async def test_update_y_delete_fuera_de_alcance(admin_client: AsyncClient, csrf: str) -> None:
    owner = await _create(admin_client, csrf, "alcance.dueno", ["read", "write", "delete"], [])
    other = await _create(admin_client, csrf, "alcance.otra", ["read", "write", "delete"], [])
    await _add_well_and_wellbore(admin_client, "alcance.dueno", owner)

    update = await _call(
        admin_client,
        "alcance.otra",
        other,
        "WMLS_UpdateInStore",
        {"WMLtypeIn": "wellbore", "XMLin": WELLBORE.replace("Sondeo", "Cambio"), "OptionsIn": ""},
    )
    assert result(update) == DENIED
    message = field(update, "SuppMsgOut")
    assert "El pozo 'w-1' esta fuera del alcance de la cuenta 'alcance.otra'" in message
    assert "permiso de" not in message

    deleted = await _call(
        admin_client,
        "alcance.otra",
        other,
        "WMLS_DeleteFromStore",
        {
            "WMLtypeIn": "wellbore",
            "QueryIn": (
                "<wellbores xmlns='http://www.witsml.org/schemas/1series' version='1.4.1.1'>"
                "<wellbore uid='wb-1' uidWell='w-1'/></wellbores>"
            ),
            "OptionsIn": "",
        },
    )
    assert result(deleted) == DENIED
    assert "fuera del alcance" in field(deleted, "SuppMsgOut")


async def test_sin_permiso_de_escritura_ni_borrado(admin_client: AsyncClient, csrf: str) -> None:
    # Lector con todos los pozos: el alcance no es el problema, falta la acción.
    reader = await _create(admin_client, csrf, "solo.lectura", ["read"], None)

    update = await _call(
        admin_client,
        "solo.lectura",
        reader,
        "WMLS_UpdateInStore",
        {"WMLtypeIn": "wellbore", "XMLin": WELLBORE, "OptionsIn": ""},
    )
    assert result(update) == DENIED
    message = field(update, "SuppMsgOut")
    expected = "La cuenta 'solo.lectura' no tiene permiso de escritura sobre objetos 'wellbore'"
    assert expected in message
    assert "alcance" not in message

    deleted = await _call(
        admin_client,
        "solo.lectura",
        reader,
        "WMLS_DeleteFromStore",
        {
            "WMLtypeIn": "wellbore",
            "QueryIn": (
                "<wellbores xmlns='http://www.witsml.org/schemas/1series' version='1.4.1.1'>"
                "<wellbore uid='wb-1' uidWell='w-1'/></wellbores>"
            ),
            "OptionsIn": "",
        },
    )
    assert result(deleted) == DENIED
    assert "permiso de borrado sobre objetos 'wellbore'" in field(deleted, "SuppMsgOut")


async def test_crear_pozo_sin_escritura_global(admin_client: AsyncClient, csrf: str) -> None:
    """Un pozo nuevo nunca está en el alcance: el motivo es el permiso, no el alcance."""
    reader = await _create(admin_client, csrf, "lector.alta", ["read"], [])
    added = await _call(
        admin_client,
        "lector.alta",
        reader,
        "WMLS_AddToStore",
        {"WMLtypeIn": "well", "XMLin": WELL, "OptionsIn": ""},
    )
    assert result(added) == DENIED
    message = field(added, "SuppMsgOut")
    assert "no tiene permiso de escritura sobre objetos 'well'" in message
    assert "alcance" not in message


async def test_motivo_en_auditoria(admin_client: AsyncClient, csrf: str) -> None:
    owner = await _create(admin_client, csrf, "audit.dueno", ["read", "write"], [])
    other = await _create(admin_client, csrf, "audit.otra", ["read", "write"], [])
    await _add_well_and_wellbore(admin_client, "audit.dueno", owner)
    await _call(
        admin_client,
        "audit.otra",
        other,
        "WMLS_UpdateInStore",
        {"WMLtypeIn": "wellbore", "XMLin": WELLBORE, "OptionsIn": ""},
    )
    events = await admin_client.get(
        "/admin-api/v1/audit-events",
        params={"result": "denied"},
        headers={"x-csrf-token": csrf},
    )
    assert events.status_code == 200, events.text
    # La auditoría guarda el mensaje completo, con acentos.
    assert "está fuera del alcance de la cuenta 'audit.otra'" in events.text


def test_witsml_denial_distingue_motivos() -> None:
    def principal(grants: tuple[Grant, ...], scope: frozenset[str] | None) -> Principal:
        return Principal(
            id="p",
            name="p",
            kind=PrincipalKind.SERVICE,
            role="writer",
            grants=grants,
            well_scope=scope,
        )

    writer = (Grant(object_type="*", action=WitsmlAction.WRITE),)
    scoped = principal(writer, frozenset({"w-1"}))
    assert scoped.witsml_denial(WitsmlAction.WRITE, "log", "w-1") is None
    assert scoped.witsml_denial(WitsmlAction.WRITE, "log", "w-2") == "scope"
    assert scoped.witsml_denial(WitsmlAction.DELETE, "log", "w-1") == "grant"
    assert principal(writer, None).witsml_denial(WitsmlAction.DELETE, "log", "w-9") == "grant"


def test_supp_msg_ascii_conserva_letras() -> None:
    from sentinel.wmls_transport.operations import _ascii_fields

    fields = _ascii_fields({"SuppMsgOut": "está fuera; creó; configuración ✓"})
    assert fields["SuppMsgOut"] == "esta fuera; creo; configuracion ?"
