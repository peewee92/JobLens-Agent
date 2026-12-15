"""Personal product: real adapters + test transport. No external network or secrets."""
import json
from pathlib import Path

from jsonschema import Draft202012Validator
from referencing import Registry, Resource
import httpx
import pytest
from fastapi.testclient import TestClient
from app.byok import calls, api
from app.main import create_app
from app.llm.preparation import validate_materials
from .test_authorized_requirement_call import DESCRIPTION
from .test_first_job_journey import first_user, save_inputs

AI = "/api/v1/ai"
EXAMPLE = Path(__file__).resolve().parents[3] / "packages/contracts/examples"
RESUME = "我负责使用 Python 开发并维护 FastAPI 服务，实现岗位数据清洗和接口测试，参与服务设计和故障排查，合成验收材料。"


def command(plan, action):
    return {"actionId": action, "planDigest": plan["planDigest"], "confirmed": True, "maxProviderCalls": 1}


def model_reply(req):
    body = json.loads(req.content)
    chat = "messages" in body
    if req.url.host == "api.deepseek.com":
        assert body["response_format"] == {"type":"json_object"}
        assert body["max_tokens"] == 4096 and "max_completion_tokens" not in body
        assert body["thinking"] == {"type":"disabled"} and "enable_thinking" not in body
        assert len(req.content) == int(req.headers["content-length"])
        schema = json.loads(body["messages"][0]["content"].split("\n")[-1])
        kind = {"resume":"job_preparation","assessments":"semantic","requirements":"requirement",
                "headline":"profile"}[next(iter(schema["properties"]))]
    else:
        spec = body["response_format"]["json_schema"] if chat else body["text"]["format"]
        kind = spec["name"]
    if kind == "job_preparation":
        rows = json.loads(body["messages"][1]["content"] if chat else body["input"])
        output = json.loads((EXAMPLE/"ai-preparation.json").read_text())
        row = next(i for i in rows if i["evidence"])
        for group in output.values():
            group[0]["requirementId"] = row["requirementId"]
        key = next(iter(row["evidence"]))
        output["resume"][0].update(evidenceId=key, suggestion=row["evidence"][key])
        output["interview"][0]["evidenceIds"] = [key]
    elif "semantic" in kind:
        payload = json.loads(body["messages"][1]["content"] if chat else body["input"][1]["content"][0]["text"])
        output = {"assessments":[{"requirementId":r["requirementId"],"verdict":"partial",
            "evidenceIds":[r["candidates"][0]["evidenceId"]],"reason":"有相关项目，熟练程度待确认。"} for r in payload["requirements"]]}
    elif "requirement" in kind:
        output = {"requirements":[{"type":"skill","originalText":"熟练掌握 Python 和 FastAPI",
            "normalizedCapability":"Python","importance":"must_have","sourceCandidateId":"S0002","confidence":.95}]}
    else:
        output = {"headline":"后端工程师","yearsOfExperience":None,"evidence":[{"key":"p","type":"project",
            "summary":"使用 Python 开发并维护 FastAPI 服务","source":"resume","evidenceSpan":"使用 Python 开发并维护 FastAPI 服务"}],
            "skills":[{"name":"Python","level":"working","evidenceKeys":["p"]}],"warnings":[]}
    value = json.dumps(output, ensure_ascii=False)
    return httpx.Response(200,json={"choices":[{"message":{"content":value}}],
        "output":[{"type":"message","content":[{"type":"output_text","text":value}]}],
        "usage":{"input_tokens":55,"output_tokens":66}})


def validate_contract(name, value):
    schemas = {p.name: json.loads(p.read_text()) for p in (EXAMPLE.parent / "schemas").glob("ai-*.schema.json")}
    registry = Registry().with_resources((k, Resource.from_contents(v)) for k, v in schemas.items())
    schema = schemas[name+".schema.json"]
    Draft202012Validator.check_schema(schema)
    Draft202012Validator(schema, registry=registry).validate(value)


def test_ai_contract_examples():
    for file in EXAMPLE.glob("ai-*.json"):
        validate_contract(file.stem, json.loads(file.read_text()))


@pytest.mark.parametrize("protocol", ["chat_completions", "responses", "deepseek"])
def test_four_explicit_calls_and_history(first_user, monkeypatch, protocol):
    monkeypatch.setenv("JOBLENS_LOCAL_PRODUCT", "1")
    monkeypatch.setattr(api, "validate_url", lambda url: url)
    sent = []
    def send(req):
        sent.append(req)
        assert req.headers["authorization"] == "Bearer test-only-secret"
        return model_reply(req)
    monkeypatch.setattr(calls, "PublicTransport", lambda: httpx.MockTransport(send))
    with TestClient(create_app(), headers={"x-joblens-connection":"1"*64}) as client:
        assert client.post(AI+"/profile-plan",json={"resumeText": RESUME}).status_code == 409
        connection = client.put(AI+"/connection", json=dict(
            baseUrl="https://api.deepseek.com" if protocol == "deepseek" else "https://test.invalid/v1",
            model="example", apiKey="test-only-secret", apiStyle="chat_completions" if protocol == "deepseek" else protocol))
        assert connection.status_code == 200 and "test-only-secret" not in connection.text
        assert not client.get(AI+"/connection",headers={"x-joblens-connection":"2"*64}).json()["connected"]
        plan = client.post(AI+"/profile-plan", json={"resumeText":RESUME}).json()
        assert not sent
        draft = client.post(AI+"/profile-calls", json=command(plan,"profile")).json()
        assert draft["status"] == "completed", draft
        session = client.get(AI+"/connection").json()
        recent = session["recentCalls"][-1]
        assert "result" not in recent and recent["connectionVersion"] == session["version"]
        receipt_url = AI+"/profile-calls/"+recent["actionId"]
        assert client.get(receipt_url).json() == draft
        assert client.get(receipt_url, headers={"x-joblens-connection":"2"*64}).status_code == 404
        duplicate = client.post(AI+"/profile-plan", json={"resumeText":RESUME}).json()
        assert client.post(AI+"/profile-calls", json=command(duplicate, "reuse")).json() == draft
        assert len(sent) == 1
        save_inputs(client, supported=True)
        job = client.post("/api/v1/job-imports/manual",json=dict(title="后端工程师", company="合成公司",description=DESCRIPTION)).json()["jobId"]
        path = "/api/v1/jobs/" + job
        review = AI+"/jobs/"+job+"/review"
        assert not client.get(review).json()["review"]
        for stage in ("requirement","semantic"):
            plan = client.get(path+"/"+stage+"-call-plan").json()
            assert plan["available"], plan
            url = path+"/"+stage+"-calls"
            payload = command(plan, stage)
            assert client.post(url,json={**payload,"confirmed":False}).status_code == 409
            run = client.post(url,json=payload).json()
            assert run["status"] == "completed", run
            assert client.post(url,json=payload).json() == run
            data = client.get(review).json()
            if stage == "requirement":
                item = data["review"]
                assert item and not data["confirmed"], data
                response = client.post(path+"/requirement-confirmations",json={
                    k:item[k] for k in ("inputHash","factsDigest","extractionId")
                } | dict(actionId="confirm",confirmed=True))
                assert response.status_code == 200, response.text
        validate_contract("ai-job-review", data)
        assert data["match"] and data["confirmed"] and len(sent)==3, data
        target = AI+"/jobs/"+job+"/preparation-calls"
        payload = command(data["preparationPlan"],"prepare")
        assert client.post(target,json={**payload,"confirmed":False}).status_code == 409
        result = client.post(target,json=payload).json()
        assert result["status"] == "completed" and result["inputTokens"] == 55, result
        assert client.get(target+"/prepare").json() == result
        assert client.post(target,json=payload).json() == result
        assert client.post(target,json={**payload,"actionId":"again"}).status_code == 409
        client.delete(AI+"/connection")
        assert not client.get(AI+"/connection").json()["connected"]
        data = client.get(review).json()
        validate_contract("ai-job-review", data)
        assert "test-only-secret" not in str(data)
        assert all(req.url.path.endswith("/responses" if protocol == "responses" else "/chat/completions") for req in sent)
        for req in sent[2:]:
            assert "岗位职责与要求" not in req.content.decode()
        assert not data["preparationPlan"] and data["materials"] == [result] and len(sent)==4


def test_unverified_materials_rejected():
    spec = (EXAMPLE/"ai-preparation.json").read_text()
    facts = [{"requirementId":"req1","evidence":{"ev1":"负责 Python 接口维护与故障定位。"}}]
    assert validate_materials(spec, facts)["interview"]
    for bad in [spec.replace("ev1","fake"), spec.replace("req1","other"),spec.replace("接口维护","100% 提升")]:
        with pytest.raises(ValueError):
            validate_materials(bad, facts)


@pytest.mark.parametrize("claim", ["5%", "15", "15%+", "1.5%", "15万"])
def test_suggestion_must_not_repurpose_a_substring_of_a_metric(claim):
    raw = json.loads((EXAMPLE/"ai-preparation.json").read_text())
    raw["resume"][0]["suggestion"] = f"接口延迟降低 {claim}"
    facts = [{"requirementId": "req1", "evidence": {"ev1": "接口延迟降低 15%"}}]
    with pytest.raises(ValueError, match="unsupported_claim"):
        validate_materials(json.dumps(raw), facts)


@pytest.mark.parametrize("provider_status", [401, 402, 404, 429, None])
def test_single_attempt_and_status_recovery(first_user, monkeypatch, provider_status):
    monkeypatch.setenv("JOBLENS_LOCAL_PRODUCT", "1")
    monkeypatch.setattr(api, "validate_url", lambda url: url)
    sent = []
    def send(req):
        sent.append(req)
        if provider_status is None:
            raise httpx.ReadTimeout("timeout")
        return httpx.Response(provider_status, json={"message": "untrusted-error-text"})

    monkeypatch.setattr(calls, "PublicTransport", lambda: httpx.MockTransport(send))
    with TestClient(create_app(), headers={"x-joblens-connection":"3"*64}) as client:
        client.put(AI+"/connection", json=dict(baseUrl="https://test.invalid/v1",
                   model="example", apiKey="test-only-secret"))
        job = client.post("/api/v1/job-imports/manual",
            json=dict(title="测试岗位", company="测试公司", description=DESCRIPTION)).json()["jobId"]
        path = "/api/v1/jobs/"+job+"/requirement-"
        action = command(client.get(path+"call-plan").json(), "once")
        call = client.post(path+"calls", json=action)
        assert call.json()["status"] == ("uncertain" if provider_status is None else "failed")
        assert call.json()["responseStatus"] == provider_status
        assert "untrusted-error-text" not in call.text
        assert client.get(path+"calls/once").json() == call.json()
        assert client.post(path+"calls", json=action).json() == call.json()
        if provider_status is None:
            assert client.post(path+"calls", json={**action, "actionId":"new"}).status_code == 409
        assert len(sent) == 1


def test_local_deepseek_proxy_is_scoped_to_official_host_and_personal_mode(first_user, monkeypatch):
    import socket
    from app.byok.transport import validate_url
    monkeypatch.setenv("JOBLENS_LOCAL_PRODUCT", "1")
    ips = ["198.18.0.206"]
    monkeypatch.setattr(socket,"getaddrinfo",lambda *a,**kw: [(0,0,0,"",(ip,443)) for ip in ips])
    endpoint = "https://api.deepseek.com"
    with pytest.raises(ValueError):
        validate_url(endpoint)
    with TestClient(create_app(),headers={"x-joblens-connection":"9"*64}) as client:
        def put(url, style="chat_completions"):
            return client.put(AI+"/connection",json=dict(baseUrl=url, model="deepseek-flash",
                              apiStyle=style, apiKey="test-only-secret"))
        for url in ("https://198.18.0.206", endpoint+".example", endpoint+":8000", endpoint+"/chat/completions"):
            assert put(url).status_code == 422
        assert put(endpoint,"responses").status_code == 422
        assert put(endpoint).status_code == 200
        ips.append("127.0.0.1")
        assert put(endpoint).status_code == 422
        ips.pop()
        monkeypatch.setenv("JOBLENS_LOCAL_PRODUCT", "0")
        assert put(endpoint).status_code == 422
