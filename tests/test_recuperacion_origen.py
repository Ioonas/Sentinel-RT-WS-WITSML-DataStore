"""La recuperación pública no revela si una cuenta existe, aun con un origen inválido."""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from sentinel.admin_api.app import create_app
from sentinel.bootstrap.container import Container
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


@pytest_asyncio.fixture
async def origen_invalido_client() -> AsyncIterator[AsyncClient]:
    # Sin esquema http(s): el correo no puede armar un enlace clicable.
    settings = build_settings().model_copy(update={"admin_origin": "admin.example.com"})
    clock = FixedClock(datetime(2026, 11, 5, 12, 0, tzinfo=UTC))
    instance = Container(settings, clock=clock, smtp_check=lambda: None)
    async with instance.engine.begin() as connection:
        await connection.run_sync(Base.metadata.drop_all)
        await connection.run_sync(Base.metadata.create_all)
    transport = ASGITransport(app=create_app(instance))
    try:
        async with AsyncClient(transport=transport, base_url="http://testserver") as http:
            assert (await http.post("/admin-api/v1/setup", json=SETUP_BODY)).status_code == 201
            yield http
    finally:
        await instance.dispose()


async def test_recuperacion_responde_igual_exista_o_no_la_cuenta(origen_invalido_client) -> None:
    client = origen_invalido_client
    ruta = "/admin-api/v1/auth/recovery"
    existente = await client.post(ruta, json={"email": "admin@example.com"})
    inexistente = await client.post(ruta, json={"email": "nadie@example.com"})
    # Si la respuesta cambia según la cuenta, el formulario revela qué correos existen.
    assert existente.status_code == inexistente.status_code, (existente.text, inexistente.text)
    assert existente.text == inexistente.text
    # Ningún correo se encola cuando el origen no sirve para armar el enlace.
    outbox = await client.get("/admin-api/v1/mail-outbox", params={"kind": "recovery"})
    assert outbox.status_code == 200, outbox.text
    assert outbox.json()["items"] == []
