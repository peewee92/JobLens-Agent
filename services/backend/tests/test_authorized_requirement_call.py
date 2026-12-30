"""Real SQLite + existing workflow + HTTP MockTransport. Never a paid call."""
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
import httpx
import pytest
from sqlalchemy import text
from app.api import deps
from app.main import app
from app.core.config import Settings
from app.application.job_requirements.authorized import AuthorizedRequirementExtraction
from app.repositories.sqlalchemy_requirement_call import SqlAlchemyRequirementCalls, AuthorizedRequirementUnitOfWork
from app.llm.authorized_requirement_factory import authorized_extractor_factory
from .test_career_agent_analysis_snapshot import synthetic_api

DESCRIPTION = "岗位职责与要求：\n熟练掌握 Python 和 FastAPI，并具备后端系统设计经验，能够独立完成服务开发与维护。"


def response(request):
    body = json.loads(request.content)
    assert body["max_output_tokens"] == 4096
    assert request.extensions["timeout"]["read"] == 60
    output = {"requirements": [{"type": "skill", "originalText": "熟练掌握 Python 和 FastAPI",
        "normalizedCapability": "Python", "importance": "must_have", "sourceCandidateId": "S0002", "confidence": .95}]}
    return httpx.Response(200, json={"output": [{"type": "message", "content": [
        {"type": "output_text", "text": json.dumps(output)}]}], "usage": {"input_tokens": 100, "output_tokens": 40}})


@pytest.fixture
def authorized(synthetic_api):
    client, factory, ids = synthetic_api
    with factory.begin() as session:
        session.execute(text("UPDATE jobs SET description=:d WHERE id=:id"), {"d": DESCRIPTION, "id": ids[0]})
    calls = []
    def handler(request):
        calls.append(request)
        return response(request)
    settings = Settings(_env_file=None,
        requirement_extractor_provider="openai", requirement_extractor_model="test-only",
        openai_api_key="never-live", openai_base_url="https://example.test/v1")
    journal = SqlAlchemyRequirementCalls(factory)
    service = AuthorizedRequirementExtraction(settings=settings,
        jobs=deps.get_job_query_repository(), requirements=deps.get_job_requirement_query_repository(),
        journal=journal, uow_factory=lambda action: AuthorizedRequirementUnitOfWork(factory, action), traces=deps.get_trace_uow_factory(),
        extractor_factory=authorized_extractor_factory(settings, journal, lambda: httpx.MockTransport(handler)))
    app.dependency_overrides[deps.get_authorized_requirement_extraction] = lambda: service
    yield client, factory, ids[0], service, calls
    app.dependency_overrides.pop(deps.get_authorized_requirement_extraction, None)


def command(client, job, action="authorized-one"):
    plan = client.get(f"/api/v1/jobs/{job}/requirement-call-plan").json()
    return dict(actionId=action, planDigest=plan["planDigest"], confirmed=True, maxProviderCalls=1)


def test_authorized_success_replay_and_saved_result(authorized):
    client, factory, job, service, calls = authorized
    path = f"/api/v1/jobs/{job}"
    payload = command(client, job)
    result = client.post(path + "/requirement-calls", json=payload)
    assert result.status_code == 200, result.text
    saved = result.json()
    assert saved["status"] == "completed", saved
    assert saved["attempts"] == 1 and saved["inputTokens"] == 100 and saved["outputTokens"] == 40
    assert client.get(path + "/requirements").json()["extractionId"] == saved["extractionId"]
    assert client.post(path + "/requirement-calls", json=payload).json() == saved
    assert client.get(path + "/requirement-calls/authorized-one").json() == saved
    assert len(calls) == 1
    assert "never-live" not in json.dumps(saved)
    changed = {**payload, "confirmed": False}
    assert client.post(path + "/requirement-calls", json=changed).status_code == 409
    assert len(calls) == 1


@pytest.mark.parametrize("collector_version", ["1.4.9", "1.5.0"])
def test_partial_collector_capture_cannot_spend_then_same_job_full_detail_can(authorized, collector_version):
    client, factory, job, _, calls = authorized
    path = f"/api/v1/jobs/{job}"
    with factory.begin() as session:
        session.execute(text("UPDATE job_sources SET source_version=:version, source_raw=:raw WHERE job_id=:job"), {
            "version": collector_version, "job": job,
            "raw": json.dumps({"descriptionQuality": "partial_jd", "requirementReviewEligible": False}),
        })
    plan = client.get(path + "/requirement-call-plan").json()
    assert plan["descriptionCharacters"] >= 40
    assert not plan["available"] and plan["blockerCode"] == "description_not_extractable"
    assert client.post(path + "/requirement-calls", json=command(client, job, "partial")).status_code == 409
    assert client.post(path + "/requirement-extractions").status_code == 422
    assert not calls

    with factory.begin() as session:
        session.execute(text("UPDATE jobs SET description=:full WHERE id=:job"), {
            "full": DESCRIPTION + "\n具有 API 服务部署和故障排查经验。", "job": job,
        })
        session.execute(text("UPDATE job_sources SET source_raw=:raw WHERE job_id=:job"), {
            "job": job, "raw": json.dumps({"descriptionQuality": "full_jd", "requirementReviewEligible": True}),
        })
    assert client.get(path + "/requirement-call-plan").json()["available"]
    result = client.post(path + "/requirement-calls", json=command(client, job, "full")).json()
    assert result["status"] == "completed" and result["attempts"] == len(calls) == 1


@pytest.mark.parametrize("change", ["no_consent", "zero_budget", "missing_budget", "stale", "inactive"])
def test_no_authorization_or_stale_means_zero_http(authorized, change):
    client, factory, job, service, calls = authorized
    payload = command(client, job)
    if change == "no_consent": payload["confirmed"] = False
    if change == "zero_budget": payload["maxProviderCalls"] = 0
    if change == "missing_budget": payload.pop("maxProviderCalls")
    if change == "stale":
        with factory.begin() as session:
            session.execute(text("UPDATE jobs SET description='changed' WHERE id=:id"), {"id": job})
    if change == "inactive":
        with factory.begin() as session:
            session.execute(text("UPDATE jobs SET user_marked_inactive=1 WHERE id=:id"), {"id": job})
    assert client.post(f"/api/v1/jobs/{job}/requirement-calls", json=payload).status_code == 409
    assert not calls


def test_timeout_unknown_is_never_automatically_retried(authorized):
    client, factory, job, service, calls = authorized
    def timeout(request):
        calls.append(request)
        raise httpx.ReadTimeout("test-only", request=request)
    service.extractor_factory = authorized_extractor_factory(service.settings, service.journal, lambda: httpx.MockTransport(timeout))
    path = f"/api/v1/jobs/{job}/requirement-calls"
    payload = command(client, job)
    saved = client.post(path, json=payload).json()
    assert saved["status"] == "uncertain" and saved["attempts"] == 1
    assert client.post(path, json=payload).json() == saved
    assert client.post(path, json=command(client, job, "second")).status_code == 409
    assert len(calls) == 1
    acknowledged = {**command(client, job, "second"), "acknowledgedPriorRequestId": payload["actionId"]}
    assert client.post(path, json=acknowledged).json()["status"] == "uncertain"
    assert len(calls) == 2


def test_artifact_and_completion_failure_roll_back_together(authorized):
    client, factory, job, service, calls = authorized
    with factory.begin() as session:
        count = session.execute(text("SELECT count(*) FROM job_requirement_extractions")).scalar_one()
        session.execute(text("CREATE TRIGGER stop_call_commit BEFORE UPDATE OF status ON requirement_calls WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT, 'test'); END"))
    payload = command(client, job)
    saved = client.post(f"/api/v1/jobs/{job}/requirement-calls", json=payload).json()
    assert saved["status"] == "failed", saved
    assert saved["attempts"] == 1 and saved["inputTokens"] == 100
    with factory() as session:
        assert session.execute(text("SELECT count(*) FROM job_requirement_extractions")).scalar_one() == count
    assert client.post(f"/api/v1/jobs/{job}/requirement-calls", json=payload).json() == saved
    assert len(calls) == 1


def test_two_tabs_share_one_attempt_and_reject_competing_command(authorized):
    client, factory, job, service, calls = authorized
    entered, release = Event(), Event()
    def wait(request):
        calls.append(request)
        entered.set()
        assert release.wait(10)
        return response(request)
    service.extractor_factory = authorized_extractor_factory(service.settings, service.journal, lambda: httpx.MockTransport(wait))
    payload = command(client, job)
    path = f"/api/v1/jobs/{job}/requirement-calls"
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(client.post, path, json=payload)
        try:
            assert entered.wait(10)
            assert client.post(path, json=payload).json()["status"] == "running"
            assert client.post(path, json={**payload, "actionId": "different"}).status_code == 409
        finally:
            release.set()
        assert first.result().json()["status"] == "completed"
    assert len(calls) == 1


def test_facts_change_during_http_preserves_old_extraction(authorized):
    client, factory, job, service, calls = authorized
    old = client.get(f"/api/v1/jobs/{job}/requirements").json()["extractionId"]
    def changed(request):
        calls.append(request)
        with factory.begin() as session:
            session.execute(text("UPDATE jobs SET description='Changed during call' WHERE id=:id"), {"id": job})
        return response(request)
    service.extractor_factory = authorized_extractor_factory(service.settings, service.journal, lambda: httpx.MockTransport(changed))
    saved = client.post(f"/api/v1/jobs/{job}/requirement-calls", json=command(client, job)).json()
    assert saved["status"] == "failed" and saved["attempts"] == 1
    assert client.get(f"/api/v1/jobs/{job}/requirements").json()["extractionId"] == old


def test_transport_checks_facts_again_before_sending(authorized):
    client, factory, job, service, calls = authorized
    original = service.extractor_factory
    from contextlib import contextmanager
    @contextmanager
    def changed(action_id, snapshot):
        with factory.begin() as session:
            session.execute(text("UPDATE jobs SET description='Changed before send with a sufficiently long description for the existing extraction workflow' WHERE id=:id"), {"id": job})
        with original(action_id, snapshot) as adapter:
            yield adapter
    service.extractor_factory = changed
    saved = client.post(f"/api/v1/jobs/{job}/requirement-calls", json=command(client, job)).json()
    assert saved["status"] == "failed" and saved["attempts"] == 0
    assert not calls
    with factory() as session:
        trace = session.execute(text("SELECT input_refs FROM trace_spans WHERE model='test-only' ORDER BY created_at DESC LIMIT 1")).scalar_one()
        assert json.loads(trace)["providerCalls"] == 0


@pytest.mark.parametrize("status", [402, 429, 500, 503, 307])
def test_http_failures_do_not_retry_or_follow_redirects(authorized, status):
    client, factory, job, service, calls = authorized
    def failed(request):
        calls.append(request)
        return httpx.Response(status, headers={"location": "https://not-allowed.test"}, json={"error": "test"})
    service.extractor_factory = authorized_extractor_factory(service.settings, service.journal, lambda: httpx.MockTransport(failed))
    saved = client.post(f"/api/v1/jobs/{job}/requirement-calls", json=command(client, job)).json()
    assert saved["status"] == "failed" and saved["attempts"] == 1
    assert saved["inputTokens"] is None and saved["outputTokens"] is None
    assert len(calls) == 1
    if status == 402:
        assert saved["responseStatus"] == 402
        assert saved["errorCode"] == "provider_payment_required"
        # An identical retry returns the saved failure, not another paid attempt.
        assert client.post(f"/api/v1/jobs/{job}/requirement-calls", json=command(client, job)).json() == saved
        assert len(calls) == 1


def test_expired_process_needs_new_explicit_acknowledgment_and_fences_old_worker(authorized):
    client, factory, job, service, calls = authorized
    entered, release = Event(), Event()
    def delayed(request):
        calls.append(request)
        if len(calls) == 1:
            entered.set()
            assert release.wait(10)
        return response(request)
    service.extractor_factory = authorized_extractor_factory(service.settings, service.journal, lambda: httpx.MockTransport(delayed))
    payload = command(client, job)
    path = f"/api/v1/jobs/{job}/requirement-calls"
    with ThreadPoolExecutor(max_workers=2) as pool:
        old = pool.submit(client.post, path, json=payload)
        try:
            assert entered.wait(10)
            with factory.begin() as session:
                session.execute(text("UPDATE requirement_calls SET created_at=datetime('now','-5 minutes') WHERE action_id=:id"), {"id": payload["actionId"]})
            assert client.get(path + "/" + payload["actionId"]).json()["status"] == "uncertain"
            assert client.post(path, json=payload).json()["status"] == "uncertain"
            next_command = {**command(client, job, "new-worker"), "acknowledgedPriorRequestId": payload["actionId"]}
            new = client.post(path, json=next_command).json()
            assert new["status"] == "completed", new
        finally:
            release.set()
        assert old.result().json()["status"] == "uncertain"
    assert client.get(f"/api/v1/jobs/{job}/requirements").json()["extractionId"] == new["extractionId"]
    assert len(calls) == 2


def test_shared_call_contracts_match_python():
    from pathlib import Path
    from app.api.v1.schemas.requirement_calls import RequirementCallCommand, RequirementCallPlan, RequirementCallRecord
    root = Path(__file__).resolve().parents[3] / "packages/contracts/schemas"
    for name, model in (("requirement-call-command", RequirementCallCommand), ("requirement-call-plan", RequirementCallPlan), ("requirement-call-record", RequirementCallRecord)):
        schema = json.loads((root / f"{name}.schema.json").read_text())
        schema.pop("$schema")
        assert schema == model.model_json_schema(by_alias=True)


def test_requirement_call_record_examples_and_compat():
    from pathlib import Path
    import jsonschema
    from app.api.v1.schemas.requirement_calls import RequirementCallRecord
    contracts = Path(__file__).resolve().parents[3] / "packages/contracts"
    record_schema = json.loads((contracts / "schemas/requirement-call-record.schema.json").read_text())
    plan_schema = json.loads((contracts / "schemas/requirement-call-plan.schema.json").read_text())
    nested_record_schema = {
        "$schema": plan_schema["$schema"],
        **plan_schema["$defs"]["RequirementCallRecord"],
    }
    examples = contracts / "examples"
    for schema in (record_schema, nested_record_schema):
        for filename in (
            "requirement-call-record.legacy.example.json",
            "requirement-call-record.zero-dispatch.example.json",
            "requirement-call-record.unknown-reason.example.json",
        ):
            sample = json.loads((examples / filename).read_text())
            jsonschema.validate(instance=sample, schema=schema)
            RequirementCallRecord.model_validate(sample)
        legacy = json.loads((examples / "requirement-call-record.legacy.example.json").read_text())
        for invalid in (
            {**legacy, "retryAfterSeconds": -1},
            {**legacy, "gatewayAttempts": -1},
            {**legacy, "gatewayReason": 123},
        ):
            with pytest.raises(jsonschema.ValidationError):
                jsonschema.validate(instance=invalid, schema=schema)
        # Validate nested plan wrapper with latestRequest populated and null.
    for latest in (
        None,
        json.loads((examples / "requirement-call-record.legacy.example.json").read_text()),
        json.loads((examples / "requirement-call-record.zero-dispatch.example.json").read_text()),
        json.loads((examples / "requirement-call-record.unknown-reason.example.json").read_text()),
    ):
        plan_doc = {
            "jobId": "job-example-001",
            "planDigest": "0" * 64,
            "inputHash": "1" * 64,
            "available": True,
            "blockerCode": None,
            "model": "joblens-local-mock",
            "maxProviderCalls": 1,
            "maxOutputTokens": 4096,
            "timeoutSeconds": 60,
            "descriptionCharacters": 40,
            "latestRequest": latest,
        }
        jsonschema.validate(instance=plan_doc, schema=plan_schema)


@pytest.mark.parametrize("status,code,reason,retry_after,attempts,expected_reason,expected_retry,expected_ga", [
    (429, "rate_limited", "rpm", "42", "0", "rpm", 42, 0),
    (429, "rate_limited", "global", "10", "0", "global", 10, 0),
    (429, "rate_limited", "ip", "15", "0", "ip", 15, 0),
    (429, "rate_limited", "daily_quota", "0", "0", "daily_quota", 0, 0),
    (429, "rate_limited", "concurrency", "1", "0", "concurrency", 1, 0),
    (429, "rate_limited", "queue_full", "1", "0", "queue_full", 1, 0),
    (429, "rate_limited", "queue_timeout", "1", "0", "queue_timeout", 1, 0),
    (429, "rate_limited", "future_reason", "bad", "0", "future_reason", None, 0),
    (402, "insufficient_credits", None, None, "0", "insufficient_credits", None, 0),
    (502, "upstream_error", "upstream_timeout", "10", "1", "upstream_timeout", None, 1),
    # SQLite stores gateway attempts only with a recognized error reason.
    (502, "upstream_error", "future_reason", "10", "1", None, None, None),
    (502, "other", "upstream_timeout", None, "1", None, None, None),
    (503, "service_unavailable", "circuit_open", "15", "0", "circuit_open", 15, 0),
    (503, "service_unavailable", "secret_internal_detail", "-9", None, "service_unavailable", None, None),
])
def test_trusted_gateway_receipt_mapping_and_history_clears_retry_after(
    authorized, status, code, reason, retry_after, attempts, expected_reason, expected_retry, expected_ga
):
    client, factory, job, service, calls = authorized
    def gw_resp(request):
        calls.append(request)
        headers = {}
        if retry_after is not None:
            headers["Retry-After"] = retry_after
        if attempts is not None:
            headers["X-Gateway-Attempts"] = attempts
        details = {"reason": reason} if reason is not None else {}
        return httpx.Response(status, headers=headers, json={
            "error": {"code": code, "message": "raw upstream text should never leak", "request_id": "gw-r1", "details": details}
        })
    service.extractor_factory = authorized_extractor_factory(
        service.settings, service.journal, lambda: httpx.MockTransport(gw_resp), trusted_gateway=True
    )
    payload = command(client, job, "gw-case-check")
    saved = client.post(f"/api/v1/jobs/{job}/requirement-calls", json=payload).json()
    assert len(calls) == 1
    assert saved["status"] == "failed"
    assert saved["attempts"] == 1
    assert saved["gatewayReason"] == expected_reason
    assert saved["retryAfterSeconds"] == expected_retry
    assert saved["gatewayAttempts"] == expected_ga
    assert "raw upstream text" not in json.dumps(saved)
    assert "secret_internal_detail" not in json.dumps(saved)
    # Historical GET must NOT re-emit retryAfterSeconds while preserving gatewayReason & gatewayAttempts.
    fetched = client.get(f"/api/v1/jobs/{job}/requirement-calls/{payload['actionId']}").json()
    assert fetched["gatewayReason"] == expected_reason
    assert fetched["gatewayAttempts"] == expected_ga
    assert fetched["retryAfterSeconds"] is None


def test_untrusted_origin_ignores_gateway_error_fields(authorized):
    client, factory, job, service, calls = authorized
    def spoofed(request):
        calls.append(request)
        return httpx.Response(
            429,
            headers={"Retry-After": "99", "X-Gateway-Attempts": "0"},
            json={"error": {"code": "rate_limited", "message": "spoof", "details": {"reason": "circuit_open"}}},
        )
    service.extractor_factory = authorized_extractor_factory(
        service.settings, service.journal, lambda: httpx.MockTransport(spoofed), trusted_gateway=False
    )
    payload = command(client, job, "untrusted-spoof")
    saved = client.post(f"/api/v1/jobs/{job}/requirement-calls", json=payload).json()
    assert saved["status"] == "failed"
    assert saved["gatewayReason"] is None
    assert saved["retryAfterSeconds"] is None
    assert saved["gatewayAttempts"] is None
    assert len(calls) == 1
