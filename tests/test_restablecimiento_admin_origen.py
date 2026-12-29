"""El restablecimiento de contraseña de un administrador exige un origen público válido."""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from sentinel.admin_api.app import create_app
from sentinel.bootstrap.container import Container
from sentinel.identity_access.domain import HumanRole
from sentinel.persistence.tables import Base
from sentinel.shared.clock import FixedClock
from tests.conftest import ADMIN_PASSWORD, CONTACT
from tests.conftest import test_settings as build_settings

SETUP_BODY = {
    "contact_email": CONTACT["contact_email"],
    "contact_phone": CONTACT["contact_phone"],
    "admin_email": "admin@example.com",
    "admin_name": "Administrador",
    "admin_password": ADMIN_PASSWORD,
}


async def _cliente(origin: str) -> AsyncIterator[AsyncClient]:
    settings = build_settings().model_copy(update={"admin_origin": origin})
    clock = FixedClock(datetime(2026, 11, 5, 12, 0, tzinfo=UTC))
    instance = Container(settings, clock=clock, smtp_check=lambda: None)
    async with instance.engine.begin() as connection:
        await connection.run_sync(Base.metadata.drop_all)
        await connection.run_sync(Base.metadata.create_all)
    transport = ASGITransport(app=create_app(instance))
    try:
        async with AsyncClient(transport=transport, base_url="http://testserver") as http:
            assert (await http.post("/admin-api/v1/setup", json=SETUP_BODY)).status_code == 201
            # El administrador no puede restablecer su propia clave desde aquí: se usa un operador.
            async with instance.request() as services:
                await services.identities.create_admin_user(
                    email="operador@example.com",
                    display_name="Operador",
                    role=HumanRole.OPERATOR,
                    password=ADMIN_PASSWORD,
                )
            yield http
    finally:
        await instance.dispose()


@pytest_asyncio.fixture
async def origen_invalido() -> AsyncIterator[AsyncClient]:
    # Sin esquema http(s): el enlace del correo no sería clicable.
    async for http in _cliente("admin.example.com"):
        yield http


@pytest_asyncio.fixture
async def origen_valido() -> AsyncIterator[AsyncClient]:
    async for http in _cliente("http://testserver"):
        yield http


async def _reset_operador(client: AsyncClient):
    csrf = client.cookies.get("sentinel_csrf") or ""
    usuarios = (await client.get("/admin-api/v1/admin-users")).json()
    user_id = next(u["id"] for u in usuarios if u["email"] == "operador@example.com")
    return await client.post(
        f"/admin-api/v1/admin-users/{user_id}/reset-password",
        headers={"x-csrf-token": csrf},
    )


async def test_reset_con_origen_invalido_no_encola_correo(origen_invalido) -> None:
    client = origen_invalido
    respuesta = await _reset_operador(client)
    # El origen se revisa antes de crear el token: la operación se rechaza.
    assert respuesta.status_code == 422, respuesta.text
    outbox = await client.get("/admin-api/v1/mail-outbox", params={"kind": "recovery"})
    assert outbox.status_code == 200, outbox.text
    assert outbox.json()["items"] == []


async def test_reset_con_origen_valido_encola_el_enlace(origen_valido) -> None:
    # Control: con un origen válido la misma operación sí encola el correo.
    client = origen_valido
    respuesta = await _reset_operador(client)
    assert respuesta.status_code == 200, respuesta.text
    outbox = await client.get("/admin-api/v1/mail-outbox", params={"kind": "recovery"})
    assert len(outbox.json()["items"]) == 1
