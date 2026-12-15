"""Private database connections verify the host using a portable public CA bundle."""
from __future__ import annotations

import certifi
from sqlalchemy.engine import URL
from collections.abc import Mapping


def workspace_provisioning_enabled(environ: Mapping[str, str]) -> bool:
    """Keep new-user workspaces available independently of public signup."""
    return environ.get("JOBLENS_WORKSPACE_PROVISIONING", environ.get("JOBLENS_OPEN_REGISTRATION", "0")) == "1"


def verified_postgres(url: URL) -> URL:
    # Some binary libpq builds look in a bundled OpenSSL path instead of the OS trust store.
    return url.set(drivername="postgresql+psycopg").update_query_dict({
        "sslmode": "verify-full", "sslrootcert": certifi.where(),
    })


def workspace_provisioner(url: URL, role_secret: bytes):
    """Bootstrap only a dedicated registration database. No application query uses the provisioning role."""
    from functools import lru_cache
    from hashlib import sha256
    import hmac
    from pathlib import Path
    from threading import Lock
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import create_engine, text
    from sqlalchemy.orm import sessionmaker
    from app.db.context import DatabaseContext

    if len(role_secret) < 32:
        raise RuntimeError("Missing dedicated workspace role secret")
    migrations = Path(__file__).resolve().parents[2] / "alembic"
    admin = create_engine(url, pool_size=1, max_overflow=0, pool_pre_ping=True, hide_parameters=True,
                          connect_args={"connect_timeout": 8})
    # Verify this dedicated connection before the deployment is considered healthy.
    try:
        with admin.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception:
        admin.dispose()
        raise RuntimeError("Registration database is unavailable") from None
    gate = Lock()

    @lru_cache(maxsize=12)
    def workspace(owner):
        # Identifiers and password contain only generated hexadecimal characters.
        name = "jl_" + sha256((url.database + ":" + owner).encode()).hexdigest()[:48]
        password = hmac.new(role_secret, name.encode(), sha256).hexdigest()
        with admin.begin() as conn:
            conn.execute(text("SELECT pg_advisory_xact_lock(hashtext(:n))"), {"n": name})
            if not conn.scalar(text("SELECT 1 FROM pg_namespace WHERE nspname=:n"), {"n": name}):
                conn.exec_driver_sql(f"CREATE SCHEMA {name}")
                conn.exec_driver_sql(f"REVOKE ALL ON SCHEMA {name} FROM PUBLIC")
                conn.exec_driver_sql(f"CREATE ROLE {name} LOGIN NOINHERIT PASSWORD '{password}'")
                db = conn.dialect.identifier_preparer.quote_identifier(url.database)
                conn.exec_driver_sql(f"GRANT CONNECT ON DATABASE {db} TO {name}")
                conn.exec_driver_sql(f"GRANT USAGE ON SCHEMA {name} TO {name}")
            conn.exec_driver_sql(f"SET LOCAL search_path TO {name}")
            cfg = Config()
            cfg.set_main_option("script_location", str(migrations))
            cfg.attributes["connection"] = conn
            command.upgrade(cfg, "head")
            conn.exec_driver_sql(f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA {name} TO {name}")
            conn.exec_driver_sql(f"REVOKE INSERT, UPDATE, DELETE ON {name}.alembic_version FROM {name}")
            conn.exec_driver_sql(f"GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA {name} TO {name}")
        runtime = create_engine(url.set(username=name, password=password), pool_pre_ping=True,
            pool_size=1, max_overflow=2, pool_timeout=8, hide_parameters=True,
            connect_args={"options": f"-c search_path={name}", "connect_timeout": 8})
        with runtime.connect() as conn:
            if conn.scalar(text("SELECT current_schema()")) != name:
                raise RuntimeError("Invalid workspace schema")
        return DatabaseContext(runtime, sessionmaker(bind=runtime, autoflush=False),
                               Path("/nonexistent/joblens-cloud-do-not-read"))

    def resolve(owner):
        # Alembic uses a process-global command context. Concurrent first login is idempotent.
        with gate:
            return workspace(owner)
    return resolve
