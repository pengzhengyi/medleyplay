"""Keep household artist profiles on Library artist IDs."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0069"
down_revision: str | None = "0068"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Move the household choices of bound artists without touching unbound choices."""
    op.create_table(
        "library_artist_profile",
        sa.Column(
            "artist_id",
            sa.String(32),
            sa.ForeignKey("library_artist.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("shown_as", sa.String(512), nullable=True),
        sa.Column("about", sa.String(1000), nullable=True),
        sa.Column("photo", sa.String(64), nullable=True),
        sa.Column("changed_at", sa.DateTime(), nullable=False),
    )
    op.execute(
        """
        INSERT INTO library_artist_profile (artist_id, shown_as, about, photo, changed_at)
        SELECT l.id, h.shown_as, h.about, h.photo, h.changed_at
        FROM artist_household h JOIN library_artist l ON l.musicbrainz_id = h.artist_id
        """
    )
    op.execute(
        "DELETE FROM artist_household"
        " WHERE artist_id IN (SELECT musicbrainz_id FROM library_artist)"
    )


def downgrade() -> None:
    """Restore linked values, refusing to discard a customized unlinked profile."""
    local = op.get_bind().scalar(
        sa.text(
            """
            SELECT 1 FROM library_artist_profile p JOIN library_artist l ON l.id = p.artist_id
            WHERE l.musicbrainz_id IS NULL AND (p.shown_as IS NOT NULL OR p.about IS NOT NULL
                   OR p.photo IS NOT NULL)
            LIMIT 1
            """
        )
    )
    if local is not None:
        message = "Cannot downgrade while unlinked Library artists have household profiles."
        raise RuntimeError(message)
    op.execute(
        """
        INSERT INTO artist_household (artist_id, shown_as, about, photo, changed_at)
        SELECT l.musicbrainz_id, p.shown_as, p.about, p.photo, p.changed_at
        FROM library_artist_profile p JOIN library_artist l ON l.id = p.artist_id
        WHERE l.musicbrainz_id IS NOT NULL
        """
    )
    op.drop_table("library_artist_profile")
