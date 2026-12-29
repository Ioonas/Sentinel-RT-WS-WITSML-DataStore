"""Concede el permiso de reenviar invitaciones a los administradores de seguridad existentes.

Los permisos se guardan por usuario al crearlo o cambiar su rol, así que las cuentas
anteriores no lo reciben por la matriz de roles.

Revision ID: a9b8c7d6e5f4
Revises: b2c3d4e5f6a7
Create Date: 2026-12-29
"""

from collections.abc import Sequence

from alembic import op

revision: str = "a9b8c7d6e5f4"
down_revision: str | Sequence[str] | None = "b2c3d4e5f6a7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        """
        UPDATE admin_users
        SET permissions = permissions || '["admin.invitations.resend"]'::jsonb
        WHERE role = 'administrador_seguridad'
          AND NOT permissions @> '["admin.invitations.resend"]'::jsonb
        """
    )


def downgrade() -> None:
    op.execute(
        "UPDATE admin_users SET permissions = permissions - 'admin.invitations.resend'"
    )
