import importlib.util
import json
from pathlib import Path
import sys
import pytest

from app.byok import product
from app.core.config import Settings

SCRIPT_ROOT = Path(__file__).resolve().parents[3] / "scripts"
sys.path.insert(0, str(SCRIPT_ROOT))
import local as launcher


def test_local_environment_does_not_inherit_models_dbs_or_demo_mode(monkeypatch, tmp_path):
    for key in ["OPENAI_API_KEY", "PROFILE_EXTRACTOR_PROVIDER", "JOBLENS_PUBLIC_DEMO", "DATABASE_URL"]:
        monkeypatch.setenv(key, "private-old-value")
    env = launcher.environment(tmp_path, None, 8124, 3124)
    assert env["JOBLENS_LOCAL_PRODUCT"] == "1"
    assert env["JOBLENS_LOCAL_CONFIG"] == ""
    assert env["DATABASE_URL"] == f"sqlite:///{tmp_path / 'local.db'}"
    assert "OPENAI_API_KEY" not in env
    assert "PROFILE_EXTRACTOR_PROVIDER" not in env
    assert "JOBLENS_PUBLIC_DEMO" not in env
    assert "JOBLENS_DEMO" not in env


def test_launcher_only_accepts_empty_or_owned_local_data(tmp_path):
    path = launcher.protected_directory(tmp_path / "personal")
    assert json.loads((path / launcher.MARKER).read_text())["status"] == "initializing"
    with pytest.raises(RuntimeError):
        launcher.protected_directory(path)
    (path / launcher.DB_NAME).touch()
    (path / launcher.MARKER).write_text(json.dumps(launcher.DATA_VERSION))
    assert launcher.protected_directory(path) == path
    (tmp_path / "foreign").mkdir()
    (tmp_path / "foreign/demo.db").write_text("do not migrate")
    with pytest.raises(RuntimeError):
        launcher.protected_directory(tmp_path / "foreign")
    assert (tmp_path / "foreign/demo.db").read_text() == "do not migrate"


def test_launcher_rejects_symlink_and_missing_database(tmp_path):
    target = tmp_path / "target"
    target.mkdir()
    link = tmp_path / "link"
    link.symlink_to(target, target_is_directory=True)
    with pytest.raises(RuntimeError):
        launcher.protected_directory(link)
    (target / launcher.MARKER).write_text(json.dumps(launcher.DATA_VERSION))
    with pytest.raises(RuntimeError):
        launcher.protected_directory(target)


@pytest.mark.parametrize("url,allowed", [
    ("http://127.0.0.1:18080/v1", True),
    ("http://127.0.0.1:18080/v1/", True),
    ("http://127.0.0.1:18080/v1?target=other", False),
    ("http://127.0.0.1:18080@192.0.2.1/v1", False),
    ("http://192.0.2.1:18080/v1", False),
    ("https://example.invalid/v1", False),
])
def test_local_requirement_gateway_is_opt_in_and_literal_loopback(monkeypatch, url, allowed):
    settings = Settings(app_env="local", openai_base_url=url, requirement_extractor_provider="openai",
                        requirement_extractor_api_style="chat_completions")
    monkeypatch.setattr(product, "get_settings", lambda: settings)
    monkeypatch.setenv("JOBLENS_LOCAL_PRODUCT", "1")
    monkeypatch.delenv("JOBLENS_LOCAL_REQUIREMENT_GATEWAY", raising=False)
    boundary = product.ConnectionBoundary(None)
    assert not boundary.uses_local_requirement_gateway()
    monkeypatch.setenv("JOBLENS_LOCAL_REQUIREMENT_GATEWAY", "1")
    assert boundary.uses_local_requirement_gateway() is allowed
    assert not product.ConnectionBoundary(None, cloud=True).uses_local_requirement_gateway()
    monkeypatch.delenv("JOBLENS_LOCAL_PRODUCT")
    assert not boundary.uses_local_requirement_gateway()
