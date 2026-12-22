"""El permiso de borrado en cascada se otorga y se retira al editar la cuenta."""

from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient, Response

from sentinel.admin_api.app import create_app
from sentinel.bootstrap.container import Container
from tests.test_borrado_cascada import FULL, WELL_QUERY, _account, _count, _load_tree
from tests.test_wmls_soap import field, result, soap

pytestmark = pytest.mark.integration

URL = "/admin-api/v1/service-accounts"
NAME = "cascada.editable"
READ_ONLY = [{"object_type": "*", "action": "read"}]


async def _view(client: AsyncClient) -> dict:
    accounts = (await client.get(URL)).json()
    return next(item for item in accounts if item["name"] == NAME)


async def _patch(client: AsyncClient, csrf: str, body: dict) -> Response:
    account = await _view(client)
    return await client.patch(
        f"{URL}/{account['id']}", headers={"x-csrf-token": csrf}, json=body
    )


async def _delete_well_in_cascade(client: AsyncClient, secret: str) -> Response:
    return await soap(
        client,
        "WMLS_DeleteFromStore",
        secret,
        {"WMLtypeIn": "well", "QueryIn": WELL_QUERY, "OptionsIn": "cascadedDelete=true"},
        username=NAME,
    )


async def test_otorgar_cascada_al_editar_permite_borrar_el_pozo_con_hijos(
    admin_client: AsyncClient, csrf: str
) -> None:
    """Caso de test22 con wcat.cert: -414 antes, éxito después, con la misma credencial."""
    secret = await _account(admin_client, csrf, NAME, FULL, cascade=False)
    await _load_tree(admin_client, secret, NAME)
    denied = await _delete_well_in_cascade(admin_client, secret)
    assert result(denied) == -414, field(denied, "SuppMsgOut")

    updated = await _patch(admin_client, csrf, {"can_cascade_delete": True})
    assert updated.status_code == 200, updated.text
    assert updated.json()["can_cascade_delete"] is True

    deleted = await _delete_well_in_cascade(admin_client, secret)
    assert result(deleted) == 1, field(deleted, "SuppMsgOut")
    assert await _count(admin_client, secret, NAME, "well", WELL_QUERY) == 0


async def test_retirar_cascada_al_editar_vuelve_a_rechazar_el_borrado(
    admin_client: AsyncClient, csrf: str
) -> None:
    secret = await _account(admin_client, csrf, NAME, FULL)
    await _load_tree(admin_client, secret, NAME)

    updated = await _patch(admin_client, csrf, {"can_cascade_delete": False})
    assert updated.status_code == 200, updated.text

    denied = await _delete_well_in_cascade(admin_client, secret)
    assert result(denied) == -414
    assert await _count(admin_client, secret, NAME, "well", WELL_QUERY) == 1


async def test_editar_otra_cosa_conserva_el_permiso(
    admin_client: AsyncClient, csrf: str
) -> None:
    await _account(admin_client, csrf, NAME, FULL)
    updated = await _patch(admin_client, csrf, {"enabled": False})
    assert updated.status_code == 200, updated.text
    assert updated.json()["can_cascade_delete"] is True


async def test_cuenta_de_solo_lectura_no_admite_cascada_al_editar(
    admin_client: AsyncClient, csrf: str
) -> None:
    await _account(admin_client, csrf, NAME, FULL, cascade=False)
    body = {"role": "reader", "grants": READ_ONLY, "can_cascade_delete": True}
    rejected = await _patch(admin_client, csrf, body)
    assert rejected.status_code == 422, rejected.text
    assert "no admite borrado en cascada" in rejected.text
    assert (await _view(admin_client))["role"] == "writer"


async def test_pasar_a_solo_lectura_retira_la_cascada(
    admin_client: AsyncClient, csrf: str
) -> None:
    """Si no se retirara, volver a dar escritura la devolvería sin que nadie lo pidiera."""
    await _account(admin_client, csrf, NAME, FULL)
    reader = await _patch(admin_client, csrf, {"role": "reader", "grants": READ_ONLY})
    assert reader.status_code == 200, reader.text
    assert reader.json()["can_cascade_delete"] is False


async def test_el_cambio_queda_en_auditoria(admin_client: AsyncClient, csrf: str) -> None:
    await _account(admin_client, csrf, NAME, FULL, cascade=False)
    await _patch(admin_client, csrf, {"can_cascade_delete": True})
    response = await admin_client.get(
        "/admin-api/v1/audit-events", params={"action": "service-account.updated"}
    )
    assert response.status_code == 200, response.text
    assert response.json()["items"][0]["details"]["can_cascade_delete"] is True


async def test_el_rechazo_indica_donde_se_otorga(
    admin_client: AsyncClient, csrf: str
) -> None:
    secret = await _account(admin_client, csrf, NAME, FULL, cascade=False)
    await _load_tree(admin_client, secret, NAME)
    denied = await _delete_well_in_cascade(admin_client, secret)
    message = field(denied, "SuppMsgOut")
    assert "se fija al crear" not in message
    assert "Cuentas de servicio" in message


async def test_el_cambio_esta_guardado_cuando_sale_la_respuesta(
    admin_client: AsyncClient, csrf: str, container: Container
) -> None:
    """El panel recarga al recibir el 200; no debe leer el permiso anterior."""
    await _account(admin_client, csrf, NAME, FULL, cascade=False)
    account_id = (await _view(admin_client))["id"]
    app = create_app(container)
    seen: list[bool] = []

    async def observed(scope, receive, send):
        async def observing_send(message):
            if message["type"] == "http.response.start":
                async with container.request() as other:
                    stored = await other.identities.get_service_account(account_id)
                    seen.append(stored.can_cascade_delete)
            await send(message)

        await app(scope, receive, observing_send)

    async with AsyncClient(
        transport=ASGITransport(app=observed),
        base_url="http://testserver",
        cookies=admin_client.cookies,
    ) as http:
        response = await http.patch(
            f"{URL}/{account_id}",
            headers={"x-csrf-token": csrf},
            json={"can_cascade_delete": True},
        )
    assert response.status_code == 200, response.text
    assert seen == [True]
