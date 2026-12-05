"""Index a source's download history, including finished jobs."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0070"
down_revision: str | None = "0069"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Make latest download outcomes searchable by source."""
    op.create_index(
        "ix_job_download_target_id",
        "job",
        ["target", "id"],
        sqlite_where=sa.text("kind = 'download_source'"),
    )


def downgrade() -> None:
    """Drop the index without changing job history."""
    op.drop_index("ix_job_download_target_id", table_name="job")
