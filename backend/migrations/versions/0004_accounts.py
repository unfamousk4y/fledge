"""Accounts: sign-in links, sessions, rate-limit counts, and account flags on subscribers.

Existing subscribers keep receiving alerts (alerts_on defaults to true) and get a
random unsubscribe token; they answer the age question on first sign-in.

Revision ID: 0004
Revises: 0003
Create Date: 2026-11-27
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0004"
down_revision: str | None = "0003"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TZ = sa.DateTime(timezone=True)


def _subscriber_fk(table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["subscriber_id"],
        ["subscribers.id"],
        name=f"fk_{table}_subscriber_id",
        ondelete="CASCADE",
    )


def upgrade() -> None:
    op.add_column(
        "subscribers",
        sa.Column("alerts_on", sa.Boolean(), nullable=False, server_default=sa.true()),
    )
    op.add_column(
        "subscribers",
        sa.Column("age_ok", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    # gen_random_uuid() is volatile, so Postgres fills every existing row with
    # its own value (122 random bits from a cryptographic generator).
    op.add_column(
        "subscribers",
        sa.Column(
            "unsubscribe_token",
            sa.Text(),
            nullable=False,
            server_default=sa.text("gen_random_uuid()::text"),
        ),
    )
    op.create_unique_constraint(
        "uq_subscribers_unsubscribe_token", "subscribers", ["unsubscribe_token"]
    )

    op.create_table(
        "login_tokens",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("subscriber_id", sa.Integer(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", TZ, nullable=False),
        sa.Column("expires_at", TZ, nullable=False),
        sa.Column("used_at", TZ),
        sa.PrimaryKeyConstraint("id", name="pk_login_tokens"),
        _subscriber_fk("login_tokens"),
        sa.UniqueConstraint("token_hash", name="uq_login_tokens_token_hash"),
    )
    op.create_table(
        "sessions",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("subscriber_id", sa.Integer(), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), nullable=False),
        sa.Column("created_at", TZ, nullable=False),
        sa.Column("expires_at", TZ, nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_sessions"),
        _subscriber_fk("sessions"),
        sa.UniqueConstraint("token_hash", name="uq_sessions_token_hash"),
    )
    op.create_table(
        "signin_requests",
        sa.Column("id", sa.BigInteger(), sa.Identity(), primary_key=True),
        sa.Column("at", TZ, nullable=False),
        sa.Column("ip_hash", sa.LargeBinary(), nullable=False),
        sa.Column("subscriber_id", sa.Integer()),
        sa.Column("emailed", sa.Boolean(), nullable=False),
        sa.PrimaryKeyConstraint("id", name="pk_signin_requests"),
        _subscriber_fk("signin_requests"),
    )
    op.create_index("ix_signin_requests_at", "signin_requests", ["at"])


def downgrade() -> None:
    op.drop_table("signin_requests")
    op.drop_table("sessions")
    op.drop_table("login_tokens")
    op.drop_constraint("uq_subscribers_unsubscribe_token", "subscribers")
    op.drop_column("subscribers", "unsubscribe_token")
    op.drop_column("subscribers", "age_ok")
    op.drop_column("subscribers", "alerts_on")
