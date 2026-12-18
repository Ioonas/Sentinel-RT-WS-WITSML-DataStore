"""Costo de agregar datos a un log o a una trayectoria en crecimiento.

Agregar una fila o una estación debe costar lo mismo con 10 o con 10 000 datos
previos: no se lee el log completo, no se consulta curva por curva y no se
reescriben las estaciones que no cambian.
"""

from __future__ import annotations

import re
from collections import Counter
from contextlib import contextmanager

from httpx import AsyncClient
from sqlalchemy import event

from tests.test_defectos_cliente import SUCCESS, _add, _setup, _station
from tests.test_wmls_soap import WITSML_NS, result, soap

CURVES = [f"C{index:02d}" for index in range(1, 20)]


def _log(uid: str, rows: range, *, header: bool = True) -> str:
    curves = "".join(
        f'<logCurveInfo uid="{c}"><mnemonic>{c}</mnemonic><unit>m</unit>'
        "<typeLogData>double</typeLogData></logCurveInfo>"
        for c in ["MD", *CURVES]
    )
    head = (
        "<nameWell>Well One</nameWell><nameWellbore>WB One</nameWellbore>"
        f"<name>{uid}</name><indexType>measured depth</indexType>"
        f"<indexCurve>MD</indexCurve>{curves}"
        if header
        else ""
    )
    data = "".join(
        f"<data>{i}," + ",".join(str(i + k) for k in range(len(CURVES))) + "</data>" for i in rows
    )
    return (
        f'<logs xmlns="{WITSML_NS}" version="1.4.1.1">'
        f'<log uid="{uid}" uidWell="w-1" uidWellbore="wb-1">{head}'
        f"<logData><mnemonicList>MD,{','.join(CURVES)}</mnemonicList>"
        f"<unitList>m,{','.join(['m'] * len(CURVES))}</unitList>{data}</logData>"
        "</log></logs>"
    )


def _trajectory(stations: range, *, header: bool = True) -> str:
    head = (
        "<nameWell>Well One</nameWell><nameWellbore>WB One</nameWellbore>"
        "<name>Trajectory One</name>"
        if header
        else ""
    )
    return (
        f'<trajectorys xmlns="{WITSML_NS}" version="1.4.1.1">'
        '<trajectory uid="tr-1" uidWell="w-1" uidWellbore="wb-1">'
        f"{head}{''.join(_station(f's{i}', 100 + i * 10) for i in stations)}"
        "</trajectory></trajectorys>"
    )


@contextmanager
def _sql(engine):
    """Cuenta sentencias por tabla y operación, y filas leídas de log_samples."""
    seen: Counter[str] = Counter()

    def before(conn, cursor, statement, parameters, context, executemany):
        verb = statement.lstrip().split()[0].upper()
        table = re.search(r"(?:FROM|INTO|UPDATE)\s+(\w+)", statement, re.IGNORECASE)
        seen[f"{verb} {table.group(1) if table else '?'}"] += 1

    def after(conn, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("SELECT") and "FROM log_samples" in statement:
            seen["filas leídas de log_samples"] += max(0, cursor.rowcount or 0)

    sync = engine.sync_engine
    event.listen(sync, "before_cursor_execute", before)
    event.listen(sync, "after_cursor_execute", after)
    try:
        yield seen
    finally:
        event.remove(sync, "before_cursor_execute", before)
        event.remove(sync, "after_cursor_execute", after)


async def _update(client: AsyncClient, secret: str, wml_type: str, xml: str) -> None:
    response = await soap(
        client, "WMLS_UpdateInStore", secret, {"WMLtypeIn": wml_type, "XMLin": xml, "OptionsIn": ""}
    )
    assert result(response) == SUCCESS, response.text


async def test_agregar_una_fila_no_lee_el_log_completo(
    admin_client: AsyncClient, csrf: str, container
) -> None:
    secret = await _setup(admin_client, csrf)
    await _add(admin_client, secret, "log", _log("log-1", range(0, 500)))
    with _sql(container.engine) as seen:
        await _update(admin_client, secret, "log", _log("log-1", range(500, 501), header=False))
    assert seen["filas leídas de log_samples"] <= 1, seen
    assert seen["SELECT log_samples"] <= 3, seen
    assert seen["INSERT log_samples"] == 1, seen


async def test_agregar_una_estacion_no_reescribe_la_trayectoria(
    admin_client: AsyncClient, csrf: str, container
) -> None:
    secret = await _setup(admin_client, csrf)
    await _add(admin_client, secret, "trajectory", _trajectory(range(0, 200)))
    with _sql(container.engine) as seen:
        await _update(
            admin_client, secret, "trajectory", _trajectory(range(200, 201), header=False)
        )
    assert seen["DELETE trajectory_stations"] == 0, seen
    assert seen["INSERT trajectory_stations"] == 1, seen
    assert seen["UPDATE trajectory_stations"] == 0, seen


async def test_estacion_intermedia_reordena_solo_lo_necesario(
    admin_client: AsyncClient, csrf: str
) -> None:
    """Una estación entre dos existentes queda en su lugar por md y la lectura es correcta."""
    secret = await _setup(admin_client, csrf)
    await _add(admin_client, secret, "trajectory", _trajectory(range(0, 5)))
    middle = _trajectory(range(0, 0), header=False).replace(
        "</trajectory>", _station("mid", 115) + "</trajectory>"
    )
    await _update(admin_client, secret, "trajectory", middle)
    response = await soap(
        admin_client,
        "WMLS_GetFromStore",
        secret,
        {
            "WMLtypeIn": "trajectory",
            "QueryIn": f'<trajectorys xmlns="{WITSML_NS}" version="1.4.1.1">'
            '<trajectory uid="tr-1" uidWell="w-1" uidWellbore="wb-1"/></trajectorys>',
            "OptionsIn": "returnElements=all",
        },
    )
    text = response.text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"')
    uids = re.findall(r'trajectoryStation uid="([^"]+)"', text)
    assert uids == ["s0", "s1", "mid", "s2", "s3", "s4"], uids
    mds = [float(md) for md in re.findall(r'<md uom="m">([^<]+)</md>', text)]
    assert mds == sorted(mds)


async def test_ultimos_valores_de_una_curva_escasa_amplian_la_ventana(
    admin_client: AsyncClient, csrf: str
) -> None:
    """requestLatestValues lee solo el final del log, pero una curva con datos
    únicamente al principio sigue devolviendo sus últimos valores."""
    secret = await _setup(admin_client, csrf)
    rows = "".join(f"<data>{i},{i * 2},{i * 3 if i < 5 else ''}</data>" for i in range(0, 300))
    xml = (
        f'<logs xmlns="{WITSML_NS}" version="1.4.1.1">'
        '<log uid="sp-1" uidWell="w-1" uidWellbore="wb-1">'
        "<nameWell>Well One</nameWell><nameWellbore>WB One</nameWellbore>"
        "<name>sp-1</name><indexType>measured depth</indexType><indexCurve>MD</indexCurve>"
        + "".join(
            f'<logCurveInfo uid="{c}"><mnemonic>{c}</mnemonic><unit>m</unit>'
            "<typeLogData>double</typeLogData></logCurveInfo>"
            for c in ("MD", "DENSA", "ESCASA")
        )
        + "<logData><mnemonicList>MD,DENSA,ESCASA</mnemonicList><unitList>m,m,m</unitList>"
        f"{rows}</logData></log></logs>"
    )
    await _add(admin_client, secret, "log", xml)
    response = await soap(
        admin_client,
        "WMLS_GetFromStore",
        secret,
        {
            "WMLtypeIn": "log",
            "QueryIn": f'<logs xmlns="{WITSML_NS}" version="1.4.1.1">'
            '<log uid="sp-1" uidWell="w-1" uidWellbore="wb-1"/></logs>',
            "OptionsIn": "returnElements=data-only;requestLatestValues=3",
        },
    )
    assert result(response) == 1, response.text
    text = response.text.replace("&lt;", "<").replace("&gt;", ">")
    data = re.findall(r"<data>([^<]*)</data>", text)
    assert data == [
        "2,,6",
        "3,,9",
        "4,,12",
        "297,594,",
        "298,596,",
        "299,598,",
    ], data
