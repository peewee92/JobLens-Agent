"""Journal explicitly authorized single-posting preparation calls and their grounded results."""
from alembic import op
import sqlalchemy as sa

revision = "20261214_0035"
down_revision = "20261030_0034"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("preparation_calls",
        sa.Column("action_id", sa.String(100), primary_key=True),
        sa.Column("job_id", sa.String(40), sa.ForeignKey("jobs.id"), nullable=False),
        sa.Column("command_digest", sa.String(64), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("response_status", sa.Integer()),
        sa.Column("input_tokens", sa.Integer()),
        sa.Column("output_tokens", sa.Integer()),
        sa.Column("result", sa.JSON()),
        sa.Column("error_code", sa.String(80)),
    )
    op.create_index("ix_preparation_calls_job_id", "preparation_calls", ["job_id"])


def downgrade():
    op.drop_table("preparation_calls")
