"""API REST administrativa con objetos cuyo XML guardado supera 10 MB en un nodo.

libxml2 limita un nodo de texto a 10 MB salvo ``huge_tree``. El XSD solo admite
un nodo tan grande en ``customData`` (contenido libre, ``xs:any``); un pozo así
debe guardarse por SOAP y leerse y borrarse por REST sin fallar.
"""

from __future__ import annotations

import pytest
from httpx import AsyncClient

from sentinel.xml_schema.namespaces import WITSML_NS
from tests.test_propiedad_objetos import _account, _call
from tests.test_wmls_soap import result

pytestmark = pytest.mark.integration

API = "/admin-api/v1"
TEXTO_MAYOR_10_MB = "x" * (11 * 1024 * 1024)


def _pozo_grande() -> str:
    return (
        f'<wells xmlns="{WITSML_NS}" version="1.4.1.1"><well uid="w-grande">'
        "<name>Pozo grande</name><numGovt>GOV-G</numGovt>"
        "<timeZone>-06:00</timeZone>"
        '<customData><dato xmlns="urn:sentinel:prueba">'
        f"{TEXTO_MAYOR_10_MB}</dato></customData>"
        "</well></wells>"
    )


async def test_overview_rest_de_pozo_con_nodo_mayor_a_10_mb(
    admin_client: AsyncClient, csrf: str
) -> None:
    name = "rest.texto.grande"
    _, secret = await _account(admin_client, csrf, name)
    added = await _call(
        admin_client, name, secret, "WMLS_AddToStore",
        {"WMLtypeIn": "well", "XMLin": _pozo_grande(), "OptionsIn": ""},
    )
    assert result(added) == 1, added.text

    overview = await admin_client.get(f"{API}/objects/well/w-grande/overview")
    assert overview.status_code == 200, overview.text
    assert overview.json()["object"]["uid"] == "w-grande"

    deleted = await admin_client.post(
        f"{API}/objects/well/w-grande/delete",
        headers={"x-csrf-token": csrf},
        json={"reason": "prueba texto grande", "confirmation": "w-grande"},
    )
    assert deleted.status_code == 200, deleted.text
