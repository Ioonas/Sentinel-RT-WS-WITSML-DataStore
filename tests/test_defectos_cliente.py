"""Defectos D-1 a D-4 reportados por el equipo del cliente WITSML.

- D-1: un rango de log con un solo extremo es abierto hacia el otro lado.
- D-2: borrar una estación de trayectoria no borra la trayectoria completa.
- D-3: ``GetCap`` sin ``dataVersion`` devuelve ``-424``.
- D-4: un keyword de ``OptionsIn`` desconocido para la función devuelve ``-440``.
"""

from __future__ import annotations

from httpx import AsyncClient

from sentinel.witsml_application.domain.codes import WmlsCode
from tests.test_wmls_soap import (
    WELL,
    WELLBORE,
    WITSML_NS,
    create_writer,
    field,
    object_count,
    result,
    soap,
)

SUCCESS = int(WmlsCode.SUCCESS)


def _log(uid: str, rows: list[int], *, decreasing: bool = False) -> str:
    ordered = sorted(rows, reverse=decreasing)
    data = "".join(f"<data>{index},{index * 10}</data>" for index in ordered)
    direction = "<direction>decreasing</direction>" if decreasing else ""
    return (
        f'<logs xmlns="{WITSML_NS}" version="1.4.1.1">'
        f'<log uid="{uid}" uidWell="w-1" uidWellbore="wb-1">'
        "<nameWell>Well One</nameWell><nameWellbore>WB One</nameWellbore>"
        f"<name>{uid}</name><indexType>measured depth</indexType>"
        f"{direction}<indexCurve>MD</indexCurve>"
        '<logCurveInfo uid="MD"><mnemonic>MD</mnemonic><unit>m</unit>'
        "<typeLogData>double</typeLogData></logCurveInfo>"
        '<logCurveInfo uid="GR"><mnemonic>GR</mnemonic><unit>gAPI</unit>'
        "<typeLogData>double</typeLogData></logCurveInfo>"
        "<logData><mnemonicList>MD,GR</mnemonicList><unitList>m,gAPI</unitList>"
        f"{data}</logData></log></logs>"
    )


def _station(uid: str, md: int) -> str:
    return (
        f'<trajectoryStation uid="{uid}"><typeTrajStation>magnetic MWD</typeTrajStation>'
        f'<md uom="m">{md}</md><tvd uom="m">{md}</tvd>'
        '<incl uom="dega">0</incl><azi uom="dega">0</azi></trajectoryStation>'
    )


TRAJECTORY_TWO_STATIONS = (
    f'<trajectorys xmlns="{WITSML_NS}" version="1.4.1.1">'
    '<trajectory uid="tr-1" uidWell="w-1" uidWellbore="wb-1">'
    "<nameWell>Well One</nameWell><nameWellbore>WB One</nameWellbore>"
    "<name>Trajectory One</name>"
    f"{_station('s1', 100)}{_station('s2', 200)}{_station('s3', 300)}"
    "</trajectory></trajectorys>"
)


async def _setup(client: AsyncClient, csrf: str) -> str:
    secret = await create_writer(client, csrf)
    for wml_type, xml in (("well", WELL), ("wellbore", WELLBORE)):
        added = await soap(
            client,
            "WMLS_AddToStore",
            secret,
            {"WMLtypeIn": wml_type, "XMLin": xml, "OptionsIn": ""},
        )
        assert result(added) == SUCCESS, added.text
    return secret


async def _add(client: AsyncClient, secret: str, wml_type: str, xml: str) -> None:
    added = await soap(
        client,
        "WMLS_AddToStore",
        secret,
        {"WMLtypeIn": wml_type, "XMLin": xml, "OptionsIn": ""},
    )
    assert result(added) == SUCCESS, added.text


async def _log_rows(client: AsyncClient, secret: str, uid: str, bounds: str) -> list[int]:
    query = (
        f'<logs xmlns="{WITSML_NS}" version="1.4.1.1">'
        f'<log uid="{uid}" uidWell="w-1" uidWellbore="wb-1">{bounds}'
        "<logData><data/></logData></log></logs>"
    )
    response = await soap(
        client,
        "WMLS_GetFromStore",
        secret,
        {"WMLtypeIn": "log", "QueryIn": query, "OptionsIn": "returnElements=all"},
    )
    assert result(response) == SUCCESS, response.text
    xml_out = field(response, "XMLout")
    rows = xml_out.split("<data>")[1:]
    return [int(float(row.split(",", 1)[0])) for row in rows]


async def test_d1_rango_de_log_con_un_solo_extremo(admin_client: AsyncClient, csrf: str) -> None:
    secret = await _setup(admin_client, csrf)
    await _add(admin_client, secret, "log", _log("log-up", [0, 1, 2, 3, 4, 5]))

    solo_inicio = '<startIndex uom="m">2</startIndex>'
    solo_fin = '<endIndex uom="m">3</endIndex>'
    ambos = '<startIndex uom="m">2</startIndex><endIndex uom="m">4</endIndex>'
    assert await _log_rows(admin_client, secret, "log-up", solo_inicio) == [2, 3, 4, 5]
    assert await _log_rows(admin_client, secret, "log-up", solo_fin) == [0, 1, 2, 3]
    assert await _log_rows(admin_client, secret, "log-up", ambos) == [2, 3, 4]


async def test_d1_log_decreciente_con_un_solo_extremo(admin_client: AsyncClient, csrf: str) -> None:
    secret = await _setup(admin_client, csrf)
    await _add(admin_client, secret, "log", _log("log-down", [0, 1, 2, 3, 4, 5], decreasing=True))
    # En un log decreciente el rango avanza hacia índices menores.
    solo_inicio = '<startIndex uom="m">3</startIndex>'
    solo_fin = '<endIndex uom="m">2</endIndex>'
    assert await _log_rows(admin_client, secret, "log-down", solo_inicio) == [3, 2, 1, 0]
    assert await _log_rows(admin_client, secret, "log-down", solo_fin) == [5, 4, 3, 2]


async def test_d1_borrado_de_rango_con_solo_inicio(admin_client: AsyncClient, csrf: str) -> None:
    secret = await _setup(admin_client, csrf)
    await _add(admin_client, secret, "log", _log("log-del", [0, 1, 2, 3, 4, 5]))
    query = (
        f'<logs xmlns="{WITSML_NS}" version="1.4.1.1">'
        '<log uid="log-del" uidWell="w-1" uidWellbore="wb-1">'
        '<startIndex uom="m">4</startIndex></log></logs>'
    )
    deleted = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {"WMLtypeIn": "log", "QueryIn": query, "OptionsIn": ""},
    )
    assert result(deleted) == SUCCESS, deleted.text
    assert await _log_rows(admin_client, secret, "log-del", "") == [0, 1, 2, 3]


async def _stations(client: AsyncClient, secret: str) -> list[str]:
    query = (
        f'<trajectorys xmlns="{WITSML_NS}" version="1.4.1.1">'
        '<trajectory uid="tr-1" uidWell="w-1" uidWellbore="wb-1"/></trajectorys>'
    )
    response = await soap(
        client,
        "WMLS_GetFromStore",
        secret,
        {"WMLtypeIn": "trajectory", "QueryIn": query, "OptionsIn": "returnElements=all"},
    )
    assert result(response) == SUCCESS, response.text
    xml_out = field(response, "XMLout")
    assert object_count(xml_out, "trajectory") == 1, xml_out
    return [part.split('"', 1)[0] for part in xml_out.split('<trajectoryStation uid="')[1:]]


async def test_d2_borrar_una_estacion_conserva_la_trayectoria(
    admin_client: AsyncClient, csrf: str
) -> None:
    secret = await _setup(admin_client, csrf)
    await _add(admin_client, secret, "trajectory", TRAJECTORY_TWO_STATIONS)

    # Ejemplo del Store API: la plantilla nombra solo la estación a borrar.
    query = (
        f'<trajectorys xmlns="{WITSML_NS}" version="1.4.1.1">'
        '<trajectory uid="tr-1" uidWell="w-1" uidWellbore="wb-1">'
        '<trajectoryStation uid="s2"/></trajectory></trajectorys>'
    )
    deleted = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {"WMLtypeIn": "trajectory", "QueryIn": query, "OptionsIn": ""},
    )
    assert result(deleted) == SUCCESS, deleted.text
    assert await _stations(admin_client, secret) == ["s1", "s3"]


async def test_d2_estacion_inexistente_no_borra_nada(admin_client: AsyncClient, csrf: str) -> None:
    secret = await _setup(admin_client, csrf)
    await _add(admin_client, secret, "trajectory", TRAJECTORY_TWO_STATIONS)
    query = (
        f'<trajectorys xmlns="{WITSML_NS}" version="1.4.1.1">'
        '<trajectory uid="tr-1" uidWell="w-1" uidWellbore="wb-1">'
        '<trajectoryStation uid="no-existe"/></trajectory></trajectorys>'
    )
    deleted = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {"WMLtypeIn": "trajectory", "QueryIn": query, "OptionsIn": ""},
    )
    assert result(deleted) == SUCCESS, deleted.text
    assert await _stations(admin_client, secret) == ["s1", "s2", "s3"]


async def test_d3_getcap_sin_data_version(admin_client: AsyncClient, csrf: str) -> None:
    secret = await create_writer(admin_client, csrf)
    absent = await soap(admin_client, "WMLS_GetCap", secret, {"OptionsIn": ""})
    assert result(absent) == int(WmlsCode.MISSING_DATA_VERSION)
    present = await soap(admin_client, "WMLS_GetCap", secret, {"OptionsIn": "dataVersion=1.4.1.1"})
    assert result(present) == SUCCESS


async def test_d4_keyword_desconocido(admin_client: AsyncClient, csrf: str) -> None:
    secret = await _setup(admin_client, csrf)
    query = f'<wells xmlns="{WITSML_NS}" version="1.4.1.1"><well/></wells>'
    unknown = await soap(
        admin_client,
        "WMLS_GetFromStore",
        secret,
        {"WMLtypeIn": "well", "QueryIn": query, "OptionsIn": "returnElement=all"},
    )
    assert result(unknown) == int(WmlsCode.KEYWORD_NOT_SUPPORTED_BY_FUNCTION)
    assert "returnElement" in field(unknown, "SuppMsgOut")

    # Un keyword válido en otra función tampoco se acepta aquí.
    other_function = await soap(
        admin_client,
        "WMLS_GetFromStore",
        secret,
        {"WMLtypeIn": "well", "QueryIn": query, "OptionsIn": "cascadedDelete=true"},
    )
    assert result(other_function) == int(WmlsCode.KEYWORD_NOT_SUPPORTED_BY_FUNCTION)

    getcap = await soap(
        admin_client,
        "WMLS_GetCap",
        secret,
        {"OptionsIn": "dataVersion=1.4.1.1&returnElements=all"},
    )
    assert result(getcap) == int(WmlsCode.KEYWORD_NOT_SUPPORTED_BY_FUNCTION)

    # Los keywords propios de cada función siguen funcionando, también con dataVersion.
    valid = await soap(
        admin_client,
        "WMLS_GetFromStore",
        secret,
        {
            "WMLtypeIn": "well",
            "QueryIn": query,
            "OptionsIn": "dataVersion=1.4.1.1&returnElements=all&maxReturnNodes=5",
        },
    )
    assert result(valid) == SUCCESS, valid.text


def _well_private(uid: str, private: bool | None) -> str:
    common = (
        ""
        if private is None
        else f"<commonData><privateGroupOnly>{str(private).lower()}</privateGroupOnly></commonData>"
    )
    return (
        f'<wells xmlns="{WITSML_NS}" version="1.4.1.1">'
        f'<well uid="{uid}"><name>{uid}</name><timeZone>Z</timeZone>{common}</well></wells>'
    )


async def _well_uids(client: AsyncClient, secret: str, options: str) -> int | list[str]:
    query = f'<wells xmlns="{WITSML_NS}" version="1.4.1.1"><well uid=""/></wells>'
    response = await soap(
        client,
        "WMLS_GetFromStore",
        secret,
        {"WMLtypeIn": "well", "QueryIn": query, "OptionsIn": options},
    )
    code = result(response)
    if code != SUCCESS:
        return code
    xml_out = field(response, "XMLout")
    return sorted(part.split('"', 1)[0] for part in xml_out.split('<well uid="')[1:])


async def test_d5_request_private_group_only(admin_client: AsyncClient, csrf: str) -> None:
    secret = await create_writer(admin_client, csrf)
    for uid, private in (("w-priv", True), ("w-pub", False), ("w-none", None)):
        await _add(admin_client, secret, "well", _well_private(uid, private))

    assert await _well_uids(admin_client, secret, "requestPrivateGroupOnly=true") == ["w-priv"]
    todos = ["w-none", "w-priv", "w-pub"]
    assert await _well_uids(admin_client, secret, "requestPrivateGroupOnly=false") == todos
    assert await _well_uids(admin_client, secret, "") == todos
    assert await _well_uids(
        admin_client, secret, "dataVersion=1.4.1.1&requestPrivateGroupOnly=TRUE"
    ) == ["w-priv"]
    assert await _well_uids(admin_client, secret, "requestPrivateGroupOnly=si") == int(
        WmlsCode.INVALID_KEYWORD_VALUE
    )
