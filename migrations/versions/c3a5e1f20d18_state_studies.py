"""state evidence + state studies; research job priority and start time

Revision ID: c3a5e1f20d18
Revises: f81603d93e14
Create Date: 2026-12-18
"""
from alembic import op
import sqlalchemy as sa

revision = 'c3a5e1f20d18'
down_revision = 'f81603d93e14'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'state_evidence',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('state', sa.String(2), nullable=False, index=True),
        sa.Column('dataset', sa.String(80), nullable=False),
        sa.Column('request', sa.JSON(), nullable=False),
        sa.Column('status', sa.String(20), nullable=False, server_default='new'),
        sa.Column('cursor', sa.Text()),
        sa.Column('records', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('bytes', sa.BigInteger(), nullable=False, server_default='0'),
        sa.Column('path', sa.String(512)),
        sa.Column('sha256', sa.String(64)),
        sa.Column('meta', sa.JSON()),
        sa.Column('error', sa.Text()),
        sa.Column('started_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('finished_at', sa.DateTime(timezone=True)),
        sa.UniqueConstraint('state', 'dataset', name='uq_state_evidence'),
    )
    op.create_table(
        'state_studies',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('state', sa.String(2), nullable=False, index=True),
        sa.Column('category', sa.String(30), nullable=False),
        sa.Column('part', sa.String(40), nullable=False, server_default=''),
        sa.Column('status', sa.String(20), nullable=False, server_default='pending'),
        sa.Column('research_request_id', sa.Integer(), sa.ForeignKey('research_requests.id', ondelete='SET NULL')),
        sa.Column('package', sa.JSON()),
        sa.Column('run', sa.JSON()),
        sa.Column('result', sa.JSON()),
        sa.Column('error', sa.Text()),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column('finished_at', sa.DateTime(timezone=True)),
        sa.UniqueConstraint('state', 'category', 'part', name='uq_state_study'),
    )
    op.add_column('research_requests', sa.Column('priority', sa.Integer(), nullable=False, server_default='0'))
    op.add_column('research_requests', sa.Column('started_at', sa.DateTime(timezone=True)))


def downgrade():
    op.drop_column('research_requests', 'started_at')
    op.drop_column('research_requests', 'priority')
    op.drop_table('state_studies')
    op.drop_table('state_evidence')
