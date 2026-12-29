"""Arrendamiento de envíos de correo (locked_until) para el worker de correo.

Revision ID: b2c3d4e5f6a7
Revises: a1c2e3f4b5d6
Create Date: 2026-12-28
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b2c3d4e5f6a7"
down_revision: str | Sequence[str] | None = "a1c2e3f4b5d6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "mail_outbox",
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
    )
    # Los envíos que quedaron en "sending" sin arrendamiento se reclaman en el
    # siguiente ciclo (locked_until NULL cuenta como vencido).


def downgrade() -> None:
    op.drop_column("mail_outbox", "locked_until")
