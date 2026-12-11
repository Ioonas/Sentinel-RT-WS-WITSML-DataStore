"""Una cuenta de solo lectura no recibe permisos de escritura, borrado ni borrado en cascada."""

from __future__ import annotations

import pytest
from httpx import AsyncClient

URL = "/admin-api/v1/service-accounts"


@pytest.mark.parametrize("action", ["write", "delete"])
async def test_reader_rejects_write_or_delete_grants(
    admin_client: AsyncClient, csrf: str, action: str
) -> None:
    response = await admin_client.post(
        URL,
        headers={"x-csrf-token": csrf},
        json={
            "name": f"lector.{action}",
            "role": "reader",
            "grants": [
                {"object_type": "*", "action": "read"},
                {"object_type": "well", "action": action},
            ],
            "well_scope": [],
        },
    )
    assert response.status_code == 422, response.text
    assert "lectura" in response.text


async def test_reader_rejects_cascade_delete(admin_client: AsyncClient, csrf: str) -> None:
    response = await admin_client.post(
        URL,
        headers={"x-csrf-token": csrf},
        json={
            "name": "lector.cascada",
            "role": "reader",
            "grants": [{"object_type": "*", "action": "read"}],
            "well_scope": [],
            "can_cascade_delete": True,
        },
    )
    assert response.status_code == 422, response.text
    assert "cascada" in response.text


async def test_changing_writer_to_reader_requires_read_only_grants(
    admin_client: AsyncClient, csrf: str
) -> None:
    created = await admin_client.post(
        URL,
        headers={"x-csrf-token": csrf},
        json={
            "name": "escritor.cambio",
            "role": "writer",
            "grants": [{"object_type": "*", "action": "write"}],
            "well_scope": [],
        },
    )
    assert created.status_code == 201, created.text
    account_id = created.json()["account"]["id"]

    rejected = await admin_client.patch(
        f"{URL}/{account_id}",
        headers={"x-csrf-token": csrf},
        json={"role": "reader"},
    )
    assert rejected.status_code == 422, rejected.text

    accepted = await admin_client.patch(
        f"{URL}/{account_id}",
        headers={"x-csrf-token": csrf},
        json={"role": "reader", "grants": [{"object_type": "*", "action": "read"}]},
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["role"] == "reader"
