"""Borrado en cascada con cuentas que tienen el permiso (Store API §6.5.2 y §6.5.4).

- Con ``cascadedDelete=true`` se borran todos los dependientes, o nada si la
  cuenta no puede borrar alguno de ellos (-414).
- Sin cascada, un padre con hijos se rechaza con -432.
- Cada petición borra un solo objeto (-444).
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient

from sentinel.xml_schema.namespaces import WITSML_NS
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

WELL_QUERY = f'<wells xmlns="{WITSML_NS}" version="1.4.1.1"><well uid="w-1"/></wells>'


async def _account(
    client: AsyncClient,
    csrf: str,
    name: str,
    grants: list[dict],
    *,
    cascade: bool = True,
) -> str:
    response = await client.post(
        "/admin-api/v1/service-accounts",
        headers={"x-csrf-token": csrf},
        json={
            "name": name,
            "role": "writer",
            "can_cascade_delete": cascade,
            "grants": grants,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["credential"]["secret"]


FULL = [
    {"object_type": "*", "action": "read"},
    {"object_type": "*", "action": "write"},
    {"object_type": "*", "action": "delete"},
]


async def _load_tree(client: AsyncClient, secret: str, name: str) -> None:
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
            username=name,
        )
        assert result(added) == 1, (object_type, field(added, "SuppMsgOut"))


async def _count(client, secret, name, object_type, query) -> int:
    read = await soap(
        client,
        "WMLS_GetFromStore",
        secret,
        {"WMLtypeIn": object_type, "QueryIn": query, "OptionsIn": "returnElements=id-only"},
        username=name,
    )
    assert result(read) == 1, field(read, "SuppMsgOut")
    return object_count(field(read, "XMLout"), object_type)


LOG_QUERY = (
    f'<logs xmlns="{WITSML_NS}" version="1.4.1.1"><log uidWell="w-1" uidWellbore="wb-1"/></logs>'
)


async def test_cascada_sin_permiso_de_borrar_un_hijo_no_borra_nada(
    admin_client: AsyncClient, csrf: str
) -> None:
    """La cuenta puede borrar pozos y sondeos, pero no logs: -414 y nada se borra."""
    name = "cascada.parcial"
    grants = [
        {"object_type": "*", "action": "read"},
        {"object_type": "*", "action": "write"},
        {"object_type": "well", "action": "delete"},
        {"object_type": "wellbore", "action": "delete"},
        {"object_type": "trajectory", "action": "delete"},
        {"object_type": "mudLog", "action": "delete"},
    ]
    secret = await _account(admin_client, csrf, name, grants)
    await _load_tree(admin_client, secret, name)

    refused = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {"WMLtypeIn": "well", "QueryIn": WELL_QUERY, "OptionsIn": "cascadedDelete=true"},
        username=name,
    )
    assert result(refused) == -414
    assert "log" in field(refused, "SuppMsgOut")
    assert await _count(admin_client, secret, name, "well", WELL_QUERY) == 1
    assert await _count(admin_client, secret, name, "log", LOG_QUERY) == 1
    assert (
        await _count(
            admin_client,
            secret,
            name,
            "trajectory",
            f'<trajectorys xmlns="{WITSML_NS}" version="1.4.1.1"><trajectory uidWell="w-1" '
            'uidWellbore="wb-1"/></trajectorys>',
        )
        == 1
    )


async def test_cascada_con_uid_en_otra_capitalizacion(
    admin_client: AsyncClient, csrf: str
) -> None:
    """La comparación de uid no distingue mayúsculas (§6.5.4)."""
    name = "cascada.mayusculas"
    secret = await _account(admin_client, csrf, name, FULL)
    await _load_tree(admin_client, secret, name)
    deleted = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {
            "WMLtypeIn": "well",
            "QueryIn": f'<wells xmlns="{WITSML_NS}" version="1.4.1.1"><well uid="W-1"/></wells>',
            "OptionsIn": "cascadedDelete=true",
        },
        username=name,
    )
    assert result(deleted) == 1, field(deleted, "SuppMsgOut")
    assert await _count(admin_client, secret, name, "log", LOG_QUERY) == 0
    assert await _count(admin_client, secret, name, "well", WELL_QUERY) == 0


async def test_cascada_en_objeto_hoja(admin_client: AsyncClient, csrf: str) -> None:
    """En un log no hay dependientes: la cascada borra solo el log."""
    name = "cascada.hoja"
    secret = await _account(admin_client, csrf, name, FULL)
    await _load_tree(admin_client, secret, name)
    deleted = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {
            "WMLtypeIn": "log",
            "QueryIn": f'<logs xmlns="{WITSML_NS}" version="1.4.1.1">'
            '<log uid="log-1" uidWell="w-1" '
            'uidWellbore="wb-1"/></logs>',
            "OptionsIn": "cascadedDelete=true",
        },
        username=name,
    )
    assert result(deleted) == 1, field(deleted, "SuppMsgOut")
    assert await _count(admin_client, secret, name, "log", LOG_QUERY) == 0
    assert await _count(admin_client, secret, name, "well", WELL_QUERY) == 1


async def test_sin_cascada_padre_con_hijos_da_432(
    admin_client: AsyncClient, csrf: str
) -> None:
    name = "cascada.falsa"
    secret = await _account(admin_client, csrf, name, FULL)
    await _load_tree(admin_client, secret, name)
    refused = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {"WMLtypeIn": "well", "QueryIn": WELL_QUERY, "OptionsIn": "cascadedDelete=false"},
        username=name,
    )
    assert result(refused) == -432


async def test_un_solo_objeto_por_borrado(admin_client: AsyncClient, csrf: str) -> None:
    """Dos objetos en QueryIn se rechazan con -444 y no se borra ninguno."""
    name = "cascada.multiple"
    secret = await _account(admin_client, csrf, name, FULL)
    for uid in ("w-1", "w-2"):
        added = await soap(
            admin_client,
            "WMLS_AddToStore",
            secret,
            {
                "WMLtypeIn": "well",
                "XMLin": f'<wells xmlns="{WITSML_NS}" version="1.4.1.1">'
                f'<well uid="{uid}"><name>{uid}</name></well></wells>',
                "OptionsIn": "",
            },
            username=name,
        )
        assert result(added) == 1
    refused = await soap(
        admin_client,
        "WMLS_DeleteFromStore",
        secret,
        {
            "WMLtypeIn": "well",
            "QueryIn": f'<wells xmlns="{WITSML_NS}" version="1.4.1.1"><well uid="w-1"/>'
            '<well uid="w-2"/></wells>',
            "OptionsIn": "cascadedDelete=true",
        },
        username=name,
    )
    assert result(refused) == -444
    assert (
        await _count(
            admin_client,
            secret,
            name,
            "well",
            f'<wells xmlns="{WITSML_NS}" version="1.4.1.1"><well/></wells>'
        )
        == 2
    )
