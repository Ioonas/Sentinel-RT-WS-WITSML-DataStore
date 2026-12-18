"""Autenticación WMLS sin repetir Argon2 en cada petición.

Argon2id es costoso a propósito. Con cuentas de servicio que llaman cada segundo,
verificarlo en cada petición consumía la mayor parte de la CPU de la API WITSML.
El servidor recuerda por un tiempo corto que un secreto ya se verificó contra el
hash guardado; los controles de estado de la cuenta se siguen haciendo siempre.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from datetime import UTC, datetime

import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from sentinel.admin_api.app import create_app
from sentinel.bootstrap.container import Container
from sentinel.identity_access.verified_secrets import VERIFIED_SECRET_TTL
from sentinel.persistence.tables import Base, ServiceAccountRow
from sentinel.shared.clock import FixedClock
from tests.conftest import ADMIN_PASSWORD, CONTACT
from tests.conftest import test_settings as build_settings
from tests.test_wmls_soap import create_writer, soap


class _CountingHasher:
    def __init__(self, inner) -> None:
        self.inner = inner
        self.verifies = 0

    def hash(self, secret: str) -> str:
        return self.inner.hash(secret)

    def verify(self, secret: str, hashed: str) -> bool:
        self.verifies += 1
        return self.inner.verify(secret, hashed)

    def needs_rehash(self, hashed: str) -> bool:
        return self.inner.needs_rehash(hashed)


@pytest_asyncio.fixture
async def env() -> AsyncIterator[tuple[AsyncClient, Container, _CountingHasher, FixedClock, str]]:
    clock = FixedClock(datetime(2026, 12, 17, 10, 0, tzinfo=UTC))
    instance = Container(build_settings(), clock=clock, smtp_check=lambda: None)
    hasher = _CountingHasher(instance.hasher)
    instance.hasher = hasher
    async with instance.engine.begin() as connection:
        await connection.run_sync(Base.metadata.drop_all)
        await connection.run_sync(Base.metadata.create_all)
    transport = ASGITransport(app=create_app(instance))
    try:
        async with AsyncClient(transport=transport, base_url="http://testserver") as http:
            response = await http.post(
                "/admin-api/v1/setup",
                json={
                    "contact_email": CONTACT["contact_email"],
                    "contact_phone": CONTACT["contact_phone"],
                    "admin_email": "admin@example.com",
                    "admin_name": "Administrador",
                    "admin_password": ADMIN_PASSWORD,
                },
            )
            assert response.status_code in (200, 201)
            secret = await create_writer(http, http.cookies.get("sentinel_csrf") or "")
            yield http, instance, hasher, clock, secret
    finally:
        await instance.dispose()


async def _version(http: AsyncClient, secret: str) -> int:
    return (await soap(http, "GetVersion", secret)).status_code


async def test_secreto_verificado_no_repite_argon2(env) -> None:
    http, _, hasher, _, secret = env
    assert await _version(http, secret) == 200
    before = hasher.verifies
    for _ in range(5):
        assert await _version(http, secret) == 200
    assert hasher.verifies == before


async def test_secreto_incorrecto_siempre_se_verifica_y_cuenta_como_fallo(env) -> None:
    http, _, hasher, _, secret = env
    assert await _version(http, secret) == 200
    before = hasher.verifies
    for _ in range(3):
        assert await _version(http, "secreto-erroneo-123456") == 401
    assert hasher.verifies == before + 3


async def test_cuenta_deshabilitada_se_rechaza_aunque_el_secreto_este_recordado(env) -> None:
    http, instance, _, _, secret = env
    assert await _version(http, secret) == 200
    async with instance.engine.begin() as connection:
        await connection.execute(ServiceAccountRow.__table__.update().values(enabled=False))
    assert await _version(http, secret) == 401


async def test_credencial_cambiada_invalida_lo_recordado(env) -> None:
    http, instance, _, _, secret = env
    assert await _version(http, secret) == 200
    new_hash = instance.hasher.hash("otro-secreto-de-servicio-1234567")
    async with instance.engine.begin() as connection:
        await connection.execute(
            ServiceAccountRow.__table__.update().values(credential_hash=new_hash)
        )
    assert await _version(http, secret) == 401
    assert await _version(http, "otro-secreto-de-servicio-1234567") == 200


async def test_lo_recordado_vence(env) -> None:
    http, _, hasher, clock, secret = env
    assert await _version(http, secret) == 200
    clock.advance(VERIFIED_SECRET_TTL.total_seconds() + 1)
    before = hasher.verifies
    assert await _version(http, secret) == 200
    assert hasher.verifies == before + 1


async def test_ultimo_uso_no_se_escribe_en_cada_peticion(env) -> None:
    http, instance, _, clock, secret = env
    assert await _version(http, secret) == 200

    async def last_used() -> datetime:
        async with instance.engine.connect() as connection:
            rows = await connection.execute(
                ServiceAccountRow.__table__.select().with_only_columns(
                    ServiceAccountRow.last_used_at
                )
            )
            return rows.scalar_one()

    first = await last_used()
    clock.advance(10)
    assert await _version(http, secret) == 200
    assert await last_used() == first
    clock.advance(60)
    assert await _version(http, secret) == 200
    assert await last_used() > first
