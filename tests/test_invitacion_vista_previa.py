"""La persona invitada ve a quién la invitó y con qué rol antes de crear su contraseña."""

from __future__ import annotations

from httpx import AsyncClient


async def test_vista_previa_no_consume_la_invitacion(admin_client: AsyncClient, csrf: str) -> None:
    invited = await admin_client.post(
        "/admin-api/v1/invitations",
        headers={"x-csrf-token": csrf},
        json={"email": "Nueva.Persona@Example.com", "role": "auditor"},
    )
    assert invited.status_code == 201, invited.text
    token = invited.json()["token"]

    preview = await admin_client.post("/admin-api/v1/invitations/preview", json={"token": token})
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["email"] == "nueva.persona@example.com"
    assert body["role"] == "auditor"
    assert body["invited_by"]
    assert body["linked_service_account"] is None

    # Verla no la gasta: todavía se puede aceptar.
    accepted = await admin_client.post(
        "/admin-api/v1/invitations/accept",
        json={"token": token, "password": "Clave-segura-de-prueba-2026"},
    )
    assert accepted.status_code == 201, accepted.text

    # Ya aceptada, la vista previa la rechaza igual que la aceptación.
    again = await admin_client.post("/admin-api/v1/invitations/preview", json={"token": token})
    assert again.status_code == 422, again.text
    assert "no es válida" in again.json()["message"]


async def test_vista_previa_token_desconocido(admin_client: AsyncClient) -> None:
    unknown = await admin_client.post(
        "/admin-api/v1/invitations/preview", json={"token": "token-que-no-existe-123"}
    )
    assert unknown.status_code == 422, unknown.text
