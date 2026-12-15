"""Dedicated hosted private service. No local filesystem DB or implicit online model."""
from __future__ import annotations

import json
import os
from pathlib import Path

# Set mode before business imports. Tenant URL resolution has no fallback.
os.environ.update({
    "APP_ENV": "cloud",
    "DATABASE_URL": "sqlite:///:memory:",
    "JOBLENS_LOCAL_PRODUCT": "0",
    "CAREER_AGENT_CHECKPOINT_PATH": "/nonexistent/joblens-cloud-do-not-read",
    "OPENAI_API_KEY": "",
    "PROFILE_EXTRACTOR_PROVIDER": "disabled",
    "CAREER_INTENT_PROVIDER": "disabled",
    "REQUIREMENT_EXTRACTOR_PROVIDER": "disabled",
    "REQUIREMENT_EXTRACTOR_FALLBACK_PROVIDER": "disabled",
    "SEMANTIC_MATCH_PROVIDER": "disabled",
})

from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from app.cloud.private_app import create_private_app
from app.cloud.postgres import verified_postgres, workspace_provisioning_enabled
from app.db.context import DatabaseContext


def database_url(value):
    try:
        url = make_url(value)
        if (url.drivername not in {"postgresql", "postgresql+psycopg"} or not url.host
                or not url.database or url.database in {"postgres", "template0", "template1"}
                or not url.username or url.query.get("sslmode") != "verify-full"
                or set(url.query) - {"sslmode", "channel_binding"}
                or "-pooler." in url.host.lower()):
            raise ValueError
        return verified_postgres(url)
    except Exception:
        raise RuntimeError("Invalid private database configuration") from None


def load_workspaces(raw: str) -> dict[str, DatabaseContext]:
    try:
        mapping = json.loads(raw)
        if not isinstance(mapping, dict) or len(mapping) > 12:
            raise ValueError
        result = {}
        identities = set()
        for owner, value in mapping.items():
            url = database_url(value)
            # A username or a different password is not a tenant boundary if both point to one DB.
            key = (url.host.lower(), url.port or 5432, url.database)
            if key in identities:
                raise ValueError
            identities.add(key)
            engine = create_engine(url, pool_size=2, max_overflow=0, pool_pre_ping=True,
                                   pool_timeout=8, connect_args={"connect_timeout": 8}, hide_parameters=True)
            result[owner] = DatabaseContext(engine, sessionmaker(bind=engine, autoflush=False),
                                            Path("/nonexistent/joblens-cloud-do-not-read"))
        return result
    except Exception:
        raise RuntimeError("Invalid private workspace configuration; check dedicated TLS URLs and account mappings.") from None



def hosted_app():
    from app.cloud.postgres import workspace_provisioner
    existing = load_workspaces(os.environ.get("JOBLENS_CLOUD_WORKSPACES") or "{}")
    secret = os.environ.get("JOBLENS_CLOUD_PROXY_SECRET", "").encode()
    provision = None
    if workspace_provisioning_enabled(os.environ):
        raw = os.environ["JOBLENS_REGISTRATION_DATABASE_URL"]
        url = database_url(raw)
        key = os.environ["JOBLENS_REGISTRATION_ROLE_SECRET"].encode()
        if key == secret or any((w.engine.url.host.lower(), w.engine.url.database) == (url.host.lower(), url.database)
                                for w in existing.values()):
            raise RuntimeError("Registration requires a separate database and role secret")
        provision = workspace_provisioner(url, key)
    return create_private_app(existing, secret, provision=provision)


app = hosted_app()
