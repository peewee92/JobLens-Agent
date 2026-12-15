"""Provider-adapter tests for Semantic Match."""
from __future__ import annotations

import json
from dataclasses import replace

import httpx
import pytest

from app.application.evidence_retrieval import EvidenceRelevanceTier, EvidenceRetrievalBasis
from app.application.semantic_match import (
    InvalidSemanticMatcherOutputError,
    SemanticCandidateInput,
    SemanticMatcherFailedError,
    SemanticMatcherUnavailableError,
    SemanticMatchVerdict,
    SemanticRequirementInput,
)
from app.domain.career_context import EvidenceType
from app.core.config import Settings
from app.domain.job_requirements import RequirementImportance, RequirementType
from app.llm.semantic_matcher_factory import build_semantic_matcher
from app.llm.semantic_matchers import (
    DisabledSemanticMatcher,
    OpenAISemanticMatcher,
)


def _requirements() -> tuple[SemanticRequirementInput, ...]:
    return (
        SemanticRequirementInput(
            requirement_id="req_mcp",
            requirement_index=0,
            type=RequirementType.SKILL,
            importance=RequirementImportance.MUST_HAVE,
            original_text="熟悉 MCP 协议",
            normalized_capability="MCP",
            candidates=(
                SemanticCandidateInput(
                    evidence_id="ev_tools",
                    evidence_type=EvidenceType.PROJECT,
                    summary="实现 Agent Function Calling、工具调用和工具集成。",
                    relevance_tier=EvidenceRelevanceTier.RELATED,
                    retrieval_basis=EvidenceRetrievalBasis.RELATED_CAPABILITY_HINT,
                ),
            ),
        ),
    )


def test_semantic_matcher_factory_defaults_disabled_and_requires_explicit_openai() -> None:
    assert isinstance(
        build_semantic_matcher(Settings(_env_file=None)), DisabledSemanticMatcher
    )
    configured = build_semantic_matcher(
        Settings(
            _env_file=None,
            semantic_match_provider="openai",
            semantic_match_model="test-model",
            openai_api_key="test-key",
        )
    )
    assert isinstance(configured, OpenAISemanticMatcher)
    assert configured.model_name == "test-model"


def test_openai_semantic_matcher_uses_strict_chat_schema_without_overall_eligibility() -> None:
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured.update(json.loads(request.content))
        output = {
            "assessments": [
                {
                    "requirementId": "R01",
                    "verdict": "partial",
                    "evidenceIds": ["E01"],
                    "reason": "工具调用经历相关，但不能证明已经具备 MCP 经验。",
                }
            ]
        }
        return httpx.Response(
            200,
            json={
                "choices": [
                    {"message": {"role": "assistant", "content": json.dumps(output)}}
                ],
                "usage": {"prompt_tokens": 120, "completion_tokens": 35},
            },
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        result = OpenAISemanticMatcher(
            api_key="test-key",
            model="test-model",
            base_url="https://example.test/v1",
            api_style="chat_completions",
            enable_thinking=False,
            max_completion_tokens=4096,
            client=client,
        ).match(_requirements())

    assert captured["url"] == "https://example.test/v1/chat/completions"
    assert captured["stream"] is False
    assert captured["enable_thinking"] is False
    assert captured["max_completion_tokens"] == 4096
    assert captured["response_format"]["type"] == "json_schema"
    schema = captured["response_format"]["json_schema"]["schema"]
    assert schema["additionalProperties"] is False
    assert "eligibility" not in json.dumps(schema).casefold()
    assert "recommendation" not in json.dumps(schema).casefold()
    system_prompt = captured["messages"][0]["content"]
    assert "related" in system_prompt
    assert "matched" in system_prompt
    assert "shared core mechanism" in system_prompt
    assert "surface workflow similarity" in system_prompt
    assert "Requirement: 熟悉 Kafka 消费者模型" in system_prompt
    assert "Evidence: 使用 RabbitMQ 实现异步消费、重试和死信队列" in system_prompt
    assert "Verdict: partial" in system_prompt
    assert "Evidence: 使用 cron 定时执行批处理任务并发送结果" in system_prompt
    assert "Verdict: not_matched" in system_prompt
    assert "Requirement: 熟悉 React Native" in system_prompt
    assert "Evidence: 使用 React 开发复杂 Web 应用" in system_prompt
    assert "Requirement: 熟悉 Redis 缓存设计" in system_prompt
    assert "Evidence: 使用 localStorage 保存浏览器偏好" in system_prompt
    assert "related-only Evidence can never justify matched" in system_prompt
    user_payload = json.loads(captured["messages"][1]["content"])
    assert user_payload["requirements"][0]["requirementId"] == "R01"
    assert user_payload["requirements"][0]["candidates"][0]["evidenceId"] == "E01"
    assert "req_mcp" not in captured["messages"][1]["content"]
    assert "ev_tools" not in captured["messages"][1]["content"]
    assert result.output.assessments[0].requirement_id == "req_mcp"
    assert result.output.assessments[0].evidence_ids == ("ev_tools",)
    assert result.output.assessments[0].verdict is SemanticMatchVerdict.PARTIAL
    assert result.input_tokens == 120
    assert result.output_tokens == 35


def test_openai_semantic_matcher_requires_configuration() -> None:
    matcher = OpenAISemanticMatcher(api_key=None, model="")
    with pytest.raises(SemanticMatcherUnavailableError):
        matcher.match(_requirements())


@pytest.mark.parametrize(("thinking", "effort"), [(None, "none"), (False, "none"), (True, "default")])
def test_groq_qwen_reserves_the_authorized_completion_budget_for_assessments(thinking, effort):
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert body["reasoning_effort"] == effort
        assert "enable_thinking" not in body
        assert body["max_completion_tokens"] == 1536
        result = {"assessments": [{"requirementId": "R01", "verdict": "partial", "evidenceIds": ["E01"], "reason": "related"}]}
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(result)}}]})

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        matcher = OpenAISemanticMatcher(
            api_key="test-key", model="qwen/qwen3.8-27b", base_url="https://api.groq.com/openai/v1",
            api_style="chat_completions", enable_thinking=thinking, max_completion_tokens=1536, client=client,
        )
        matcher.match(_requirements())


@pytest.mark.parametrize("invalid", [False, True])
def test_long_shared_input_uses_scoped_labels_and_still_rejects_cross_references(invalid) -> None:
    first, = _requirements()
    candidates = tuple(replace(first.candidates[0], evidence_id=f"ev_{i}") for i in range(13))
    rows = tuple(replace(first, requirement_id=f"req_{i}", requirement_index=i,
                         candidates=candidates if i != 5 else first.candidates) for i in range(13))
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        fields = body["response_format"]["json_schema"]["schema"]["$defs"]["_SemanticAssessmentSchema"]["properties"]
        sent = json.loads(body["messages"][1]["content"])
        assert fields["requirementId"]["enum"] == [r["requirementId"] for r in sent["requirements"]]
        assert fields["evidenceIds"]["items"]["enum"] == list(sent["evidence"])
        assert sent["requirements"][5]["relatedIds"] == ["E14"]
        assert sent["requirements"][12]["relatedIds"][-1] == "E13"
        answer = {"assessments": [
            {"requirementId": row["requirementId"], "verdict": "partial", "reason": "有可迁移经验",
             "evidenceIds": ["E13" if invalid else row["relatedIds"][-1]]} for row in sent["requirements"]
        ]}
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(answer)}}]})

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        matcher = OpenAISemanticMatcher(api_key="test-key", model="test", api_style="chat_completions", client=client)
        if invalid:
            with pytest.raises(InvalidSemanticMatcherOutputError, match="out-of-scope evidence at row 6"):
                matcher.match(rows)
        else:
            result = matcher.match(rows)
            assert result.output.assessments[5].evidence_ids == ("ev_tools",)
            assert result.output.assessments[-1].evidence_ids == ("ev_12",)


def test_model_cannot_use_another_requirements_short_evidence_reference() -> None:
    first, = _requirements()
    second = replace(
        first, requirement_id="req_next", requirement_index=1,
        candidates=(replace(first.candidates[0], evidence_id="ev_another"),),
    )

    def handler(request: httpx.Request) -> httpx.Response:
        sent = json.loads(json.loads(request.content)["messages"][1]["content"])["requirements"]
        assert [row["candidates"][0]["evidenceId"] for row in sent] == ["E01", "E02"]
        answer = {"assessments": [
            {"requirementId": row["requirementId"], "verdict": "partial", "evidenceIds": ["E01"], "reason": "related"}
            for row in sent
        ]}
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(answer)}}]})

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        matcher = OpenAISemanticMatcher(api_key="test-key", model="test-model", api_style="chat_completions", client=client)
        with pytest.raises(InvalidSemanticMatcherOutputError, match="unknown request reference"):
            matcher.match((first, second))


def test_same_evidence_has_one_label_when_authorized_for_multiple_requirements() -> None:
    first, = _requirements()
    second = replace(first, requirement_id="req_next", requirement_index=1)

    def handler(request: httpx.Request) -> httpx.Response:
        sent = json.loads(json.loads(request.content)["messages"][1]["content"])["requirements"]
        assert [row["candidates"][0]["evidenceId"] for row in sent] == ["E01", "E01"]
        answer = {"assessments": [
            {"requirementId": row["requirementId"], "verdict": "partial", "evidenceIds": ["E01"], "reason": "related"}
            for row in sent
        ]}
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(answer)}}]})

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        matcher = OpenAISemanticMatcher(api_key="test-key", model="test-model", api_style="chat_completions", client=client)
        result = matcher.match((first, second))
    assert [item.requirement_id for item in result.output.assessments] == ["req_mcp", "req_next"]
    assert [item.evidence_ids for item in result.output.assessments] == [("ev_tools",), ("ev_tools",)]


def test_openai_semantic_matcher_maps_invalid_json_to_provider_failure() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"choices": [{"message": {"role": "assistant", "content": "not-json"}}]},
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        matcher = OpenAISemanticMatcher(
            api_key="test-key",
            model="test-model",
            api_style="chat_completions",
            client=client,
        )
        with pytest.raises(SemanticMatcherFailedError, match="ValidationError|json"):
            matcher.match(_requirements())


def test_prompt_distinguishes_alternatives_from_shared_context():
    from app.llm.semantic_matchers import _SYSTEM_PROMPT

    assert 'is satisfied by either branch' in _SYSTEM_PROMPT
    assert 'Judge any shared qualifier separately' in _SYSTEM_PROMPT
    assert '待核对的是实验室脚本用途，而不是 Bash' in _SYSTEM_PROMPT
    assert 'language of originalText' in _SYSTEM_PROMPT
