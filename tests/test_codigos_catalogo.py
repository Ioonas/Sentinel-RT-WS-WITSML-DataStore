"""Códigos del Apéndice A que la API emite según las reglas de la Store API 1.4.1.

Cada caso envía una petición que incumple una regla "MUST [else error -NNN]" del
documento WITSML_STORE_API_V1.4.1 y comprueba el código devuelto. Los objetos
de partida son los de ``tests.test_wmls_soap`` (pozo w-1, sondeo wb-1, log-1,
tr-1 y mud-1).
"""

from __future__ import annotations

from dataclasses import dataclass

import pytest
from httpx import AsyncClient

from sentinel.xml_schema.namespaces import API_NS, WITSML_NS
from tests.test_wmls_soap import (
    LOG,
    MUDLOG,
    TRAJECTORY,
    WELL,
    WELLBORE,
    field,
    object_count,
    result,
    soap,
)

pytestmark = pytest.mark.integration

W = WITSML_NS
V = 'version="1.4.1.1"'
NAME = "codigos.escritor"


@dataclass(frozen=True)
class Case:
    code: int
    operation: str
    object_type: str
    xml: str
    options: str = ""
    capabilities: str = ""


def _log_query(body: str = "", attrs: str = 'uid="log-1"') -> str:
    return (
        f'<logs xmlns="{W}" {V}><log uidWell="w-1" uidWellbore="wb-1" {attrs}>'
        f"{body}</log></logs>"
    )


def _log_add(curves: str, data: str, extra: str = "") -> str:
    return (
        f'<logs xmlns="{W}" {V}><log uid="log-n" uidWell="w-1" uidWellbore="wb-1">'
        "<nameWell>Well One</nameWell><nameWellbore>WB One</nameWellbore>"
        "<name>Log N</name><indexType>measured depth</indexType>"
        f"{extra}<indexCurve>MD</indexCurve>{curves}{data}</log></logs>"
    )


def _curve(uid: str, mnemonic: str, unit: str = "m") -> str:
    return (
        f'<logCurveInfo uid="{uid}"><mnemonic>{mnemonic}</mnemonic><unit>{unit}</unit>'
        "<typeLogData>double</typeLogData></logCurveInfo>"
    )


CURVES = _curve("c1", "MD") + _curve("c2", "GR", "gAPI")


def _caps(
    *,
    api: str = "1.4.1",
    client_api: str = "1.4.1",
    schemas: str = "1.4.1.0,1.4.1.1",
) -> str:
    return (
        f'<capClients xmlns="{API_NS}" version="{api}">'
        f'<capClient apiVers="{client_api}"><schemaVersion>{schemas}</schemaVersion>'
        "</capClient></capClients>"
    )


WELL_Q = f'<wells xmlns="{W}" {V}><well uid="w-1"/></wells>'

CASES: dict[str, Case] = {
    # Plantillas (Store API §4.1.1.1 y §6.4.4)
    "401_get_raiz_singular": Case(-401, "WMLS_GetFromStore", "well", f'<well xmlns="{W}" {V}/>'),
    "401_add_raiz_singular": Case(
        -401, "WMLS_AddToStore", "well", f'<well xmlns="{W}" {V} uid="w-9"><name>x</name></well>'
    ),
    "403_get_sin_namespace": Case(
        -403, "WMLS_GetFromStore", "well", f'<wells {V}><well uid="w-1"/></wells>'
    ),
    "403_add_sin_namespace": Case(
        -403, "WMLS_AddToStore", "well", f'<wells {V}><well uid="w-9"><name>x</name></well></wells>'
    ),
    "468_get_sin_version": Case(
        -468, "WMLS_GetFromStore", "well", f'<wells xmlns="{W}"><well uid="w-1"/></wells>'
    ),
    "468_delete_sin_version": Case(
        -468, "WMLS_DeleteFromStore", "well", f'<wells xmlns="{W}"><well uid="w-1"/></wells>'
    ),
    "486_add_tipo_distinto": Case(-486, "WMLS_AddToStore", "well", WELLBORE),
    "486_get_tipo_distinto": Case(
        -486, "WMLS_GetFromStore", "log", WELL_Q
    ),
    # OptionsIn (§6.1.7)
    "411_options_con_espacios": Case(
        -411, "WMLS_GetFromStore", "well", WELL_Q, "returnElements = all"
    ),
    "411_options_sin_igual": Case(-411, "WMLS_GetFromStore", "well", WELL_Q, "returnElements"),
    "402_max_return_nodes_cero": Case(
        -402, "WMLS_GetFromStore", "log", _log_query(), "maxReturnNodes=0"
    ),
    "402_max_return_nodes_texto": Case(
        -402, "WMLS_GetFromStore", "log", _log_query(), "maxReturnNodes=muchos"
    ),
    "442_compresion_no_soportada": Case(
        -442, "WMLS_GetFromStore", "well", WELL_Q, "compressionMethod=gzip"
    ),
    "1055_interval_range_fuera_de_mudlog": Case(
        -1055, "WMLS_GetFromStore", "log", _log_query(), "intervalRangeInclusion=any-part"
    ),
    # CapabilitiesIn (§4.2.3)
    "466_capabilities_no_conforme": Case(
        -466, "WMLS_GetFromStore", "well", WELL_Q, capabilities="<capClients/>"
    ),
    "467_api_no_soportada": Case(
        -467,
        "WMLS_GetFromStore",
        "well",
        WELL_Q,
        capabilities=_caps(api="1.3.1", client_api="1.3.1"),
    ),
    "465_apivers_distinta": Case(
        -465, "WMLS_GetFromStore", "well", WELL_Q, capabilities=_caps(client_api="1.3.1")
    ),
    "404_schema_versions_desordenadas": Case(
        -404, "WMLS_GetFromStore", "well", WELL_Q, capabilities=_caps(schemas="1.4.1.1,1.4.1.0")
    ),
    "473_schema_version_no_coincide": Case(
        -473, "WMLS_GetFromStore", "well", WELL_Q, capabilities=_caps(schemas="1.3.1.1,1.4.1.0")
    ),
    # AddToStore (§6.4.4)
    "406_sondeo_sin_uidwell": Case(
        -406,
        "WMLS_AddToStore",
        "wellbore",
        f'<wellbores xmlns="{W}" {V}><wellbore uid="wb-9"><nameWell>Well One</nameWell>'
        "<name>WB</name></wellbore></wellbores>",
    ),
    "406_curva_sin_uid": Case(
        -406,
        "WMLS_AddToStore",
        "log",
        _log_add(
            "<logCurveInfo><mnemonic>MD</mnemonic><unit>m</unit>"
            "<typeLogData>double</typeLogData></logCurveInfo>",
            "",
        ),
    ),
    "464_uid_hijo_repetido": Case(
        -464, "WMLS_AddToStore", "log", _log_add(_curve("c1", "MD") + _curve("C1", "GR"), "")
    ),
    "447_mnemonic_repetido": Case(
        -447, "WMLS_AddToStore", "log", _log_add(_curve("c1", "MD") + _curve("c2", "md"), "")
    ),
    "459_mnemonic_con_caracter_especial": Case(
        -459, "WMLS_AddToStore", "log", _log_add(_curve("c1", "MD") + _curve("c2", "G/R"), "")
    ),
    "457_indice_no_es_primero": Case(
        -457,
        "WMLS_AddToStore",
        "log",
        _log_add(
            CURVES,
            "<logData><mnemonicList>GR,MD</mnemonicList><unitList>gAPI,m</unitList>"
            "<data>50,0</data></logData>",
        ),
    ),
    "1051_fila_con_valores_de_mas": Case(
        -1051,
        "WMLS_AddToStore",
        "log",
        _log_add(
            CURVES,
            "<logData><mnemonicList>MD,GR</mnemonicList><unitList>m,gAPI</unitList>"
            "<data>0,50,7</data></logData>",
        ),
    ),
    "434_datos_sin_mnemonic_list": Case(
        -434,
        "WMLS_AddToStore",
        "log",
        _log_add(CURVES, "<logData><unitList>m,gAPI</unitList><data>0,50</data></logData>"),
    ),
    "454_indices_en_unidades_distintas": Case(
        -454,
        "WMLS_AddToStore",
        "log",
        _log_add(
            CURVES,
            "",
            '<startIndex uom="m">0</startIndex><endIndex uom="ft">10</endIndex>',
        ),
    ),
    "455_indices_con_datum_distinto": Case(
        -455,
        "WMLS_AddToStore",
        "log",
        _log_add(
            CURVES,
            "",
            '<startIndex uom="m" datum="KB">0</startIndex>'
            '<endIndex uom="m" datum="GL">10</endIndex>',
        ),
    ),
    "478_mayusculas_en_uid_padre": Case(
        -478,
        "WMLS_AddToStore",
        "wellbore",
        f'<wellbores xmlns="{W}" {V}><wellbore uid="wb-9" uidWell="W-1">'
        "<nameWell>Well One</nameWell><name>WB</name></wellbore></wellbores>",
    ),
    "484_falta_obligatorio": Case(
        -484,
        "WMLS_AddToStore",
        "well",
        f'<wells xmlns="{W}" {V}><well uid="w-9"><timeZone>-06:00</timeZone></well></wells>',
    ),
    # UpdateInStore (§6.7.4)
    "483_update_no_conforme": Case(
        -483,
        "WMLS_UpdateInStore",
        "well",
        f'<wells xmlns="{W}" {V}><well uid="w-1"><desconocido>1</desconocido></well></wells>',
    ),
    "445_update_elemento_vacio": Case(
        -445,
        "WMLS_UpdateInStore",
        "well",
        f'<wells xmlns="{W}" {V}><well uid="w-1"><country/></well></wells>',
    ),
    "446_update_uom_sin_valor": Case(
        -446,
        "WMLS_UpdateInStore",
        "well",
        f'<wells xmlns="{W}" {V}><well uid="w-1"><waterDepth uom="m"/></well></wells>',
    ),
    "448_update_estacion_sin_uid": Case(
        -448,
        "WMLS_UpdateInStore",
        "trajectory",
        f'<trajectorys xmlns="{W}" {V}><trajectory uid="tr-1" uidWell="w-1" uidWellbore="wb-1">'
        '<trajectoryStation><typeTrajStation>magnetic MWD</typeTrajStation>'
        '<md uom="m">5</md></trajectoryStation></trajectory></trajectorys>',
    ),
    "480_update_curva_nueva_y_existente": Case(
        -480,
        "WMLS_UpdateInStore",
        "log",
        _log_query(
            _curve("c3", "ROP", "m/h")
            + "<logData><mnemonicList>MD,GR,ROP</mnemonicList><unitList>m,gAPI,m/h</unitList>"
            "<data>20,70,3</data></logData>"
        ),
    ),
    "436_update_curva_nueva_con_rango": Case(
        -436,
        "WMLS_UpdateInStore",
        "log",
        _log_query(
            '<startIndex uom="m">20</startIndex><endIndex uom="m">20</endIndex>'
            + _curve("c3", "ROP", "m/h")
            + "<logData><mnemonicList>MD,ROP</mnemonicList><unitList>m,m/h</unitList>"
            "<data>20,3</data></logData>"
        ),
    ),
    # DeleteFromStore (§6.5.4)
    "444_borrado_de_varios_objetos": Case(
        -444,
        "WMLS_DeleteFromStore",
        "well",
        f'<wells xmlns="{W}" {V}><well uid="w-1"/><well uid="w-2"/></wells>',
    ),
    "416_uid_vacio": Case(
        -416, "WMLS_DeleteFromStore", "well", f'<wells xmlns="{W}" {V}><well uid=""/></wells>'
    ),
    "417_uom_vacio": Case(
        -417,
        "WMLS_DeleteFromStore",
        "well",
        f'<wells xmlns="{W}" {V}><well uid="w-1"><waterDepth uom=""/></well></wells>',
    ),
    "418_estacion_sin_uid": Case(
        -418,
        "WMLS_DeleteFromStore",
        "trajectory",
        f'<trajectorys xmlns="{W}" {V}><trajectory uid="tr-1" uidWell="w-1" '
        'uidWellbore="wb-1"><trajectoryStation/></trajectory></trajectorys>',
    ),
    "419_contenedor_vacio": Case(
        -419,
        "WMLS_DeleteFromStore",
        "well",
        f'<wells xmlns="{W}" {V}><well uid="w-1"><commonData/></well></wells>',
    ),
    "419_logdata_vacio": Case(-419, "WMLS_DeleteFromStore", "log", _log_query("<logData/>")),
    "420_obligatorio_vacio": Case(
        -420,
        "WMLS_DeleteFromStore",
        "well",
        f'<wells xmlns="{W}" {V}><well uid="w-1"><name/></well></wells>',
    ),
    "437_mnemonic_list_en_borrado": Case(
        -437,
        "WMLS_DeleteFromStore",
        "log",
        _log_query("<logData><mnemonicList>GR</mnemonicList></logData>"),
    ),
    "1052_borrar_curva_indice": Case(
        -1052, "WMLS_DeleteFromStore", "log", _log_query('<logCurveInfo uid="c1"/>')
    ),
    # GetFromStore (§4.1.5 y §6.6.4)
    "429_logdata_repetido": Case(
        -429,
        "WMLS_GetFromStore",
        "log",
        _log_query(
            "<logData><mnemonicList>MD</mnemonicList></logData>"
            "<logData><mnemonicList>GR</mnemonicList></logData>"
        ),
    ),
    "438_recurrentes_asimetricos": Case(
        -438,
        "WMLS_GetFromStore",
        "log",
        _log_query(
            "<logCurveInfo><mnemonic>MD</mnemonic></logCurveInfo>"
            "<logCurveInfo><unit>gAPI</unit></logCurveInfo>"
        ),
    ),
    "439_recurrente_vacio": Case(
        -439,
        "WMLS_GetFromStore",
        "log",
        _log_query(
            "<logCurveInfo><mnemonic>MD</mnemonic></logCurveInfo>"
            "<logCurveInfo><mnemonic/></logCurveInfo>"
        ),
    ),
    "460_mnemonics_distintos": Case(
        -460,
        "WMLS_GetFromStore",
        "log",
        _log_query(
            "<logCurveInfo><mnemonic>GR</mnemonic></logCurveInfo>"
            "<logData><mnemonicList>MD</mnemonicList></logData>"
        ),
    ),
    "461_curva_sin_mnemonic": Case(
        -461,
        "WMLS_GetFromStore",
        "log",
        _log_query("<logCurveInfo><unit/></logCurveInfo>"),
    ),
    "462_logdata_sin_mnemonic_list": Case(
        -462, "WMLS_GetFromStore", "log", _log_query("<logData><data/></logData>")
    ),
    "482_mnemonic_repetido_en_consulta": Case(
        -482,
        "WMLS_GetFromStore",
        "log",
        _log_query("<logData><mnemonicList>MD,GR,gr</mnemonicList></logData>"),
    ),
    "458_rango_profundidad_y_tiempo": Case(
        -458,
        "WMLS_GetFromStore",
        "log",
        _log_query(
            '<startIndex uom="m">0</startIndex>'
            "<startDateTimeIndex>2026-01-01T00:00:00Z</startDateTimeIndex>"
        ),
    ),
    "475_data_only_sin_objeto": Case(
        -475,
        "WMLS_GetFromStore",
        "log",
        f'<logs xmlns="{W}" {V}><log uidWell="w-1" uidWellbore="wb-1"/></logs>',
        "returnElements=data-only",
    ),
}


async def _writer(client: AsyncClient, csrf: str) -> str:
    response = await client.post(
        "/admin-api/v1/service-accounts",
        headers={"x-csrf-token": csrf},
        json={
            "name": NAME,
            "role": "writer",
            "can_cascade_delete": True,
            "grants": [
                {"object_type": "*", "action": "read"},
                {"object_type": "*", "action": "write"},
                {"object_type": "*", "action": "delete"},
            ],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["credential"]["secret"]


async def _load(client: AsyncClient, secret: str) -> None:
    for object_type, xml in (
        ("well", WELL),
        ("wellbore", WELLBORE),
        ("log", LOG),
        ("trajectory", TRAJECTORY),
        ("mudLog", MUDLOG),
    ):
        added = await soap(
            client,
            "WMLS_AddToStore",
            secret,
            {"WMLtypeIn": object_type, "XMLin": xml, "OptionsIn": ""},
            username=NAME,
        )
        assert result(added) == 1, (object_type, field(added, "SuppMsgOut"))


async def _call(client: AsyncClient, secret: str, case: Case):
    queries = ("WMLS_GetFromStore", "WMLS_DeleteFromStore")
    template = "QueryIn" if case.operation in queries else "XMLin"
    return await soap(
        client,
        case.operation,
        secret,
        {
            "WMLtypeIn": case.object_type,
            template: case.xml,
            "OptionsIn": case.options,
            "CapabilitiesIn": case.capabilities,
        },
        username=NAME,
    )


@pytest.mark.parametrize("name", sorted(CASES))
async def test_codigo_definido(admin_client: AsyncClient, csrf: str, name: str) -> None:
    case = CASES[name]
    secret = await _writer(admin_client, csrf)
    await _load(admin_client, secret)
    response = await _call(admin_client, secret, case)
    assert result(response) == case.code, field(response, "SuppMsgOut")


async def test_borrar_elemento_vacio_no_borra_el_objeto(
    admin_client: AsyncClient, csrf: str
) -> None:
    """§6.5.4.1: un elemento vacío sin uid borra solo ese elemento, no el pozo."""
    secret = await _writer(admin_client, csrf)
    await _load(admin_client, secret)
    deleted = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {
            "WMLtypeIn": "well",
            "QueryIn": f'<wells xmlns="{W}" {V}><well uid="w-1"><numAPI/></well></wells>',
            "OptionsIn": "cascadedDelete=true",
        },
        username=NAME,
    )
    assert result(deleted) == 1, field(deleted, "SuppMsgOut")
    read = await soap(
        admin_client,
        "WMLS_GetFromStore",
        secret,
        {"WMLtypeIn": "well", "QueryIn": WELL_Q, "OptionsIn": "returnElements=all"},
        username=NAME,
    )
    xml_out = field(read, "XMLout")
    assert object_count(xml_out, "well") == 1
    assert "numAPI" not in xml_out
    assert "GOV-1" in xml_out
    log = await soap(
        admin_client,
        "WMLS_GetFromStore",
        secret,
        {"WMLtypeIn": "log", "QueryIn": _log_query(), "OptionsIn": "returnElements=id-only"},
        username=NAME,
    )
    assert object_count(field(log, "XMLout"), "log") == 1


def test_todos_los_codigos_tienen_mensaje_base() -> None:
    """WMLS_GetBaseMsg devuelve el texto del Apéndice A para cada código del catálogo."""
    from sentinel.witsml_application.domain.codes import WmlsCode, base_message

    sin_texto = [code.name for code in WmlsCode if base_message(int(code)) == "Unknown error code."]
    assert sin_texto == []


async def test_cascada_sin_soporte_del_servidor_da_442(
    admin_client: AsyncClient, csrf: str, container
) -> None:
    """Si el capServer no publica cascadedDelete, el keyword no está soportado (-442)."""
    from sqlalchemy import text

    secret = await _writer(admin_client, csrf)
    await _load(admin_client, secret)
    async with container.engine.begin() as connection:
        await connection.execute(text("UPDATE server_config SET cascaded_delete = false"))
    response = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {"WMLtypeIn": "well", "QueryIn": WELL_Q, "OptionsIn": "cascadedDelete=true"},
        username=NAME,
    )
    assert result(response) == -442, field(response, "SuppMsgOut")


async def test_borrar_la_unica_ubicacion_obligatoria_da_421(
    admin_client: AsyncClient, csrf: str
) -> None:
    """referencePoint exige al menos un location: no se puede borrar el último (-421)."""
    secret = await _writer(admin_client, csrf)
    well = (
        f'<wells xmlns="{W}" {V}><well uid="w-rp"><name>Con punto</name>'
        "<timeZone>-06:00</timeZone>"
        '<referencePoint uid="rp1"><name>KB</name>'
        '<location uid="loc1"><wellCRS uidRef="crs1">CRS</wellCRS>'
        '<latitude uom="dega">19.4</latitude><longitude uom="dega">-99.1</longitude>'
        "</location></referencePoint></well></wells>"
    )
    added = await soap(
        admin_client,
        "WMLS_AddToStore",
        secret,
        {"WMLtypeIn": "well", "XMLin": well, "OptionsIn": ""},
        username=NAME,
    )
    assert result(added) == 1, field(added, "SuppMsgOut")
    response = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {
            "WMLtypeIn": "well",
            "QueryIn": f'<wells xmlns="{W}" {V}><well uid="w-rp">'
            '<referencePoint uid="rp1"><location uid="loc1"/></referencePoint>'
            "</well></wells>",
            "OptionsIn": "",
        },
        username=NAME,
    )
    assert result(response) == -421, field(response, "SuppMsgOut")


async def test_plantilla_demasiado_grande_da_1006(
    admin_client: AsyncClient, csrf: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    from sentinel.wmls_transport import operations

    secret = await _writer(admin_client, csrf)
    monkeypatch.setattr(operations, "MAX_TEMPLATE_BYTES", 200)
    response = await soap(
        admin_client,
        "WMLS_AddToStore",
        secret,
        {"WMLtypeIn": "well", "XMLin": WELL + " " * 300, "OptionsIn": ""},
        username=NAME,
    )
    assert result(response) == -1006, field(response, "SuppMsgOut")


@pytest.mark.parametrize(
    ("timeout", "expected"), [(False, -1001), (True, -1005)], ids=["fallo", "tiempo"]
)
async def test_fallo_de_base_de_datos_en_alta(
    admin_client: AsyncClient,
    csrf: str,
    monkeypatch: pytest.MonkeyPatch,
    timeout: bool,
    expected: int,
) -> None:
    """Un fallo de la base de datos responde con su código WMLS, no con un fault 500."""
    from sqlalchemy.exc import DBAPIError

    from sentinel.persistence.repositories import SqlAlchemyWellRepository

    class Orig(Exception):
        sqlstate = "57014" if timeout else "XX000"

    async def falla(self, record) -> None:  # noqa: ANN001
        raise DBAPIError("INSERT", {}, Orig())

    secret = await _writer(admin_client, csrf)
    monkeypatch.setattr(SqlAlchemyWellRepository, "add", falla)
    response = await soap(
        admin_client,
        "WMLS_AddToStore",
        secret,
        {"WMLtypeIn": "well", "XMLin": WELL, "OptionsIn": ""},
        username=NAME,
    )
    assert response.status_code == 200
    assert result(response) == expected, field(response, "SuppMsgOut")
