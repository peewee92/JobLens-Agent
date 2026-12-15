"""Exercise provisioning against PostgreSQL, not just SQLite boundary doubles.

Run with: LC_ALL=C LANG=C uv run --extra cloud --with pgserver python -m pytest tests/test_cloud_workspace_postgres.py
"""
import pytest
from sqlalchemy import make_url, text

pgserver = pytest.importorskip("pgserver")

from app.cloud.postgres import workspace_provisioner


def test_registration_roles_have_separate_schemas_and_limited_privileges(tmp_path, monkeypatch):
    monkeypatch.setenv("LC_ALL", "C")
    monkeypatch.setenv("LANG", "C")
    server = pgserver.get_server(tmp_path / "postgres")
    contexts = []
    try:
        url = make_url(server.get_uri()).set(drivername="postgresql+psycopg")
        resolve = workspace_provisioner(url, b"test-registration-secret-32-bytes")
        alpha, beta = resolve("alpha"), resolve("beta")
        contexts.extend((alpha, beta))
        with alpha.engine.connect() as a, beta.engine.connect() as b:
            schema_a = a.scalar(text("SELECT current_schema()"))
            schema_b = b.scalar(text("SELECT current_schema()"))
            assert schema_a != schema_b
            assert a.scalar(text("SELECT version_num FROM alembic_version")) == b.scalar(text("SELECT version_num FROM alembic_version"))
            assert not a.scalar(text("SELECT rolsuper FROM pg_roles WHERE rolname = current_user"))
            assert not a.scalar(text("SELECT has_schema_privilege(current_user, :schema, 'USAGE')"), {"schema": schema_b})
            assert not b.scalar(text("SELECT has_schema_privilege(current_user, :schema, 'USAGE')"), {"schema": schema_a})
            assert not a.scalar(text("SELECT has_table_privilege(current_user, :table, 'UPDATE')"), {"table": f"{schema_a}.alembic_version"})
        assert resolve("alpha") is alpha
    finally:
        for context in contexts:
            context.engine.dispose()
        server.cleanup()
