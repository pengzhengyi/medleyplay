"""Keep a household's LAN sharing choices by network."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0068"
down_revision: str | None = "0067"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create the profile table without enrolling any networks."""
    op.create_table(
        "lan_profile",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("nickname", sa.String(64), nullable=False),
        sa.Column("mode", sa.String(6), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.CheckConstraint("mode IN ('off', 'manual', 'auto')", name="mode"),
        sa.CheckConstraint("revision >= 1", name="revision"),
    )


def downgrade() -> None:
    """Remove only the LAN sharing profiles."""
    op.drop_table("lan_profile")
