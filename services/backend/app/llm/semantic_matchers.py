"""Semantic Match provider adapters used by the Phase 4 workflow."""
from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import replace
from typing import Any
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app.application.semantic_match.call_boundary import semantic_input_payload
from app.application.evidence_retrieval.models import EvidenceRelevanceTier
from app.application.ports.semantic_matcher import AbstractSemanticMatcher
from app.application.semantic_match.errors import (
    InvalidSemanticMatcherOutputError,
    SemanticMatcherFailedError,
    SemanticMatcherUnavailableError,
    SemanticModelAuthorizationRequiredError,
)
from app.application.semantic_match.models import (
    SemanticMatchAssessmentOutput,
    SemanticMatchOutput,
    SemanticMatcherResult,
    SemanticMatchVerdict,
    SemanticRequirementInput,
)


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class _SemanticAssessmentSchema(_StrictModel):
    requirement_id: str = Field(alias="requirementId", min_length=1, max_length=255)
    verdict: SemanticMatchVerdict
    evidence_ids: list[str] = Field(alias="evidenceIds", max_length=50)
    reason: str = Field(min_length=1, max_length=2000)


class _SemanticOutputSchema(_StrictModel):
    assessments: list[_SemanticAssessmentSchema] = Field(min_length=1, max_length=50)


class DisabledSemanticMatcher(AbstractSemanticMatcher):
    @property
    def model_name(self) -> str:
        return "semantic-match-disabled"

    def match(
        self,
        requirements: tuple[SemanticRequirementInput, ...],
    ) -> SemanticMatcherResult:
        raise SemanticMatcherUnavailableError(
            "Semantic Match provider is disabled. Configure an approved provider before execution."
        )


class AuthorizationRequiredSemanticMatcher(DisabledSemanticMatcher):
    """Fail closed on legacy HTTP routes lacking per-request authorization."""

    def match(self, requirements: tuple[SemanticRequirementInput, ...]) -> SemanticMatcherResult:
        raise SemanticModelAuthorizationRequiredError(
            "Live semantic matching is unavailable: per-request model authorization and cost tracking are not yet supported on this route."
        )


class FixtureSemanticMatcher(AbstractSemanticMatcher):
    """Deterministic local matcher for tests and contract validation only."""

    @property
    def model_name(self) -> str:
        return "fixture-semantic-matcher"

    def match(
        self,
        requirements: tuple[SemanticRequirementInput, ...],
    ) -> SemanticMatcherResult:
        assessments: list[SemanticMatchAssessmentOutput] = []
        for requirement in requirements:
            direct_ids = tuple(
                item.evidence_id
                for item in requirement.candidates
                if item.relevance_tier is EvidenceRelevanceTier.DIRECT
            )
            if direct_ids:
                assessments.append(
                    SemanticMatchAssessmentOutput(
                        requirement_id=requirement.requirement_id,
                        verdict=SemanticMatchVerdict.MATCHED,
                        evidence_ids=direct_ids,
                        reason="Fixture: direct evidence explicitly supports the requirement.",
                    )
                )
                continue

            related_ids = tuple(item.evidence_id for item in requirement.candidates)
            assessments.append(
                SemanticMatchAssessmentOutput(
                    requirement_id=requirement.requirement_id,
                    verdict=SemanticMatchVerdict.PARTIAL,
                    evidence_ids=related_ids,
                    reason=(
                        "Fixture: retrieved evidence is relevant but does not explicitly prove "
                        "the full requirement."
                    ),
                )
            )

        return SemanticMatcherResult(
            output=SemanticMatchOutput(assessments=tuple(assessments)),
            model=self.model_name,
        )


class OpenAISemanticMatcher(AbstractSemanticMatcher):
    """OpenAI-compatible Semantic Match adapter with strict structured output."""

    def __init__(
        self,
        *,
        api_key: str | None,
        model: str,
        base_url: str = "https://api.openai.com/v1",
        api_style: str = "responses",
        enable_thinking: bool | None = None,
        max_completion_tokens: int | None = None,
        timeout_seconds: float = 60.0,
        client: httpx.Client | None = None,
    ) -> None:
        self._api_key = api_key
        self._model = model.strip()
        self._base_url = base_url.rstrip("/")
        self._api_style = api_style.strip().casefold()
        self._enable_thinking = enable_thinking
        self._max_completion_tokens = max_completion_tokens
        self._timeout_seconds = timeout_seconds
        self._client = client

    @property
    def model_name(self) -> str:
        return self._model or "openai-unconfigured"

    def match(
        self,
        requirements: tuple[SemanticRequirementInput, ...],
    ) -> SemanticMatcherResult:
        if not self._api_key or not self._model:
            raise SemanticMatcherUnavailableError(
                "OpenAI Semantic Match requires OPENAI_API_KEY and SEMANTIC_MATCH_MODEL."
            )
        if not requirements:
            raise SemanticMatcherFailedError(
                "OpenAI Semantic Match requires at least one requirement input."
            )

        schema = _SemanticOutputSchema.model_json_schema(by_alias=True)
        # These short references only exist inside one provider round trip.
        # Keep actual IDs in authorization, validation, traces and saved reports.
        evidence_ids: dict[tuple[str, str], str] = {}
        evidence_refs: dict[str, str] = {}
        requirement_ids: dict[str, str] = {}
        wire_requirements = []
        for index, item in enumerate(requirements, 1):
            ref = f"R{index:02d}"
            requirement_ids[ref] = item.requirement_id
            candidates = []
            for candidate in item.candidates:
                # The same evidence can be offered to several requirements. A
                # stable request-local label avoids two names for the same fact,
                # without authorizing it for any requirements it wasn't sent to.
                evidence_ref = evidence_refs.setdefault(
                    candidate.evidence_id, f"E{len(evidence_refs) + 1:02d}"
                )
                evidence_ids[ref, evidence_ref] = candidate.evidence_id
                candidates.append(replace(candidate, evidence_id=evidence_ref))
            wire_requirements.append(replace(item, requirement_id=ref, candidates=tuple(candidates)))
        # Also constrain the provider's JSON schema (sent in the prompt in JSON
        # mode). The local check below still enforces each individual pairing.
        fields = schema["$defs"]["_SemanticAssessmentSchema"]["properties"]
        fields["requirementId"]["enum"] = list(requirement_ids)
        if evidence_refs:
            fields["evidenceIds"]["items"]["enum"] = list(evidence_refs.values())
        else:
            fields["evidenceIds"]["maxItems"] = 0
        user_payload = json.dumps(
            semantic_input_payload(tuple(wire_requirements)),
            ensure_ascii=False,
            separators=(",", ":"),
        )
        if self._api_style == "responses":
            request_url = f"{self._base_url}/responses"
            request_body: dict[str, Any] = {
                "model": self._model,
                "store": False,
                "input": [
                    {
                        "role": "system",
                        "content": [{"type": "input_text", "text": _SYSTEM_PROMPT}],
                    },
                    {
                        "role": "user",
                        "content": [{"type": "input_text", "text": user_payload}],
                    },
                ],
                "text": {
                    "format": {
                        "type": "json_schema",
                        "name": "semantic_match",
                        "description": (
                            "Evidence-grounded semantic judgments for retrieved Profile Evidence"
                        ),
                        "strict": True,
                        "schema": schema,
                    }
                },
            }
            if self._max_completion_tokens is not None:
                request_body["max_output_tokens"] = self._max_completion_tokens
            output_text = _response_output_text
            input_tokens_key = "input_tokens"
            output_tokens_key = "output_tokens"
        elif self._api_style == "chat_completions":
            request_url = f"{self._base_url}/chat/completions"
            request_body = {
                "model": self._model,
                "messages": [
                    {"role": "system", "content": _SYSTEM_PROMPT},
                    {"role": "user", "content": user_payload},
                ],
                "stream": False,
                "response_format": {
                    "type": "json_schema",
                    "json_schema": {
                        "name": "semantic_match",
                        "description": (
                            "Evidence-grounded semantic judgments for retrieved Profile Evidence"
                        ),
                        "strict": True,
                        "schema": schema,
                    },
                },
            }
            if urlsplit(self._base_url).hostname == "api.groq.com" and self._model == "qwen/qwen3.8-27b":
                # The completion cap includes reasoning. Leave it for the full
                # structured assessment unless deep reasoning was opted into.
                request_body["reasoning_effort"] = "default" if self._enable_thinking else "none"
            elif self._enable_thinking is not None:
                request_body["enable_thinking"] = self._enable_thinking
            if self._max_completion_tokens is not None:
                request_body["max_completion_tokens"] = self._max_completion_tokens
            output_text = _chat_completion_output_text
            input_tokens_key = "prompt_tokens"
            output_tokens_key = "completion_tokens"
        else:
            raise SemanticMatcherUnavailableError(
                "OpenAI Semantic Match API style must be responses or chat_completions."
            )

        try:
            if self._client is not None:
                response = self._client.post(
                    request_url,
                    headers={
                        "Authorization": f"Bearer {self._api_key}",
                        "Content-Type": "application/json",
                    },
                    json=request_body,
                )
            else:
                with httpx.Client(timeout=self._timeout_seconds) as client:
                    response = client.post(
                        request_url,
                        headers={
                            "Authorization": f"Bearer {self._api_key}",
                            "Content-Type": "application/json",
                        },
                        json=request_body,
                    )
            response.raise_for_status()
            payload = response.json()
            parsed = _SemanticOutputSchema.model_validate_json(output_text(payload))
        except SemanticMatcherFailedError:
            raise
        except httpx.HTTPStatusError as error:
            trace_id = _response_trace_id(error.response)
            trace_suffix = f", traceId={trace_id}" if trace_id else ""
            raise SemanticMatcherFailedError(
                "OpenAI Semantic Match failed: "
                f"HTTPStatusError(status={error.response.status_code}{trace_suffix})"
            ) from error
        except (httpx.HTTPError, json.JSONDecodeError, ValidationError, KeyError) as error:
            raise SemanticMatcherFailedError(
                f"OpenAI Semantic Match failed: {type(error).__name__}"
            ) from error

        usage = payload.get("usage") if isinstance(payload, dict) else None
        assessments = []
        for index, item in enumerate(parsed.assessments, 1):
            ref = item.requirement_id
            if ref not in requirement_ids:
                problem = "requirement"
            elif any(key not in evidence_refs.values() for key in item.evidence_ids):
                problem = "evidence"
            elif any((ref, key) not in evidence_ids for key in item.evidence_ids):
                problem = "out-of-scope evidence"
            else:
                assessments.append(SemanticMatchAssessmentOutput(
                    requirement_id=requirement_ids[ref], verdict=item.verdict,
                    evidence_ids=tuple(evidence_ids[ref, key] for key in item.evidence_ids),
                    reason=item.reason,
                ))
                continue
            # Never include the returned string (potentially personal text) in traces.
            raise InvalidSemanticMatcherOutputError(
                f"Semantic Match returned an unknown request reference: {problem} at row {index}."
            )
        return SemanticMatcherResult(
            output=SemanticMatchOutput(assessments=tuple(assessments)),
            model=self._model,
            input_tokens=_optional_int(usage, input_tokens_key),
            output_tokens=_optional_int(usage, output_tokens_key),
        )


def _response_output_text(payload: Any) -> str:
    if not isinstance(payload, dict):
        raise SemanticMatcherFailedError("OpenAI response must be a JSON object")
    for item in _iter_dicts(payload.get("output")):
        if item.get("type") != "message":
            continue
        for content in _iter_dicts(item.get("content")):
            if content.get("type") == "refusal":
                raise SemanticMatcherFailedError("OpenAI refused Semantic Match")
            if content.get("type") == "output_text" and isinstance(content.get("text"), str):
                return content["text"]
    raise SemanticMatcherFailedError("OpenAI response contained no output_text")


def _chat_completion_output_text(payload: Any) -> str:
    if not isinstance(payload, dict):
        raise SemanticMatcherFailedError(
            "OpenAI Chat Completions response must be a JSON object"
        )
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        raise SemanticMatcherFailedError(
            "OpenAI Chat Completions response contained no choices"
        )
    choice = choices[0]
    if not isinstance(choice, dict):
        raise SemanticMatcherFailedError(
            "OpenAI Chat Completions choice must be a JSON object"
        )
    message = choice.get("message")
    if not isinstance(message, dict):
        raise SemanticMatcherFailedError(
            "OpenAI Chat Completions response contained no message"
        )
    refusal = message.get("refusal")
    if isinstance(refusal, str) and refusal:
        raise SemanticMatcherFailedError("OpenAI refused Semantic Match")
    content = message.get("content")
    if isinstance(content, str) and content:
        return content
    for item in _iter_dicts(content):
        if item.get("type") == "refusal":
            raise SemanticMatcherFailedError("OpenAI refused Semantic Match")
        if item.get("type") in {"text", "output_text"} and isinstance(
            item.get("text"), str
        ):
            return item["text"]
    raise SemanticMatcherFailedError(
        "OpenAI Chat Completions response contained no text content"
    )


def _iter_dicts(value: Any) -> Iterable[dict[str, Any]]:
    if not isinstance(value, list):
        return ()
    return (item for item in value if isinstance(item, dict))


def _optional_int(value: Any, key: str) -> int | None:
    if not isinstance(value, dict):
        return None
    result = value.get(key)
    return result if isinstance(result, int) and result >= 0 else None


def _response_trace_id(response: httpx.Response) -> str | None:
    for header in ("x-trace-id", "trace-id"):
        value = response.headers.get(header)
        if value and value.strip():
            return value.strip()[:128]
    try:
        payload = response.json()
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    value = payload.get("traceId")
    return value.strip()[:128] if isinstance(value, str) and value.strip() else None


_SYSTEM_PROMPT = """Judge how well each supplied Profile Evidence candidate supports one JobRequirement.

Rules:
- Use only the supplied JobRequirement and candidate Evidence as career facts. You may use general technical/domain knowledge only to judge the relationship between capabilities explicitly named in those inputs; never invent unstated career facts.
- Return each requested requirement exactly once and in the same order.
- When there is an evidence dictionary, directIds and relatedIds are the ONLY
  permitted evidenceIds for that row. Look up the exact keys; never number them
  by position. An empty directIds forbids matched. If both lists are empty,
  return not_matched with evidenceIds=[] and state what needs verification.
  Cite at most two strongest examples per row. Check each ID against its row.
  Use project names or concrete descriptions in reasons, never opaque IDs such as E01 or R02.
- Copy requirementId and evidenceIds exactly from the input. For each assessment, cite only IDs listed in that requirement's own candidates; do not copy evidence from another requirement unless it is also a candidate for this one.
- matched means cited Evidence explicitly demonstrates the requirement.
- Preserve the logical operator in originalText. An explicit "X or Y" (或、任选其一、同等或等效条件) is satisfied by either branch; never call one alternative "half" of the requirement or require both. Judge any shared qualifier separately. If the evidence supports one alternative but not the shared context, name only the missing context when explaining a partial verdict.
- Explain the concrete advantage, remaining gap or uncertainty in each reason.
  Distinguish lack of evidence from an actual conflict and name what to verify first.
- Write the reason in the language of originalText; keep technical identifiers and any quoted words verbatim.
- related-only Evidence can never justify matched.
- A technology listed in a stack or mentioned in an interface-design role does not by itself demonstrate hands-on proficiency or ownership of implementation.
- partial requires a meaningful shared core mechanism, protocol/runtime semantics, data model, API pattern, or implementation concern that makes the demonstrated capability genuinely transferable to the requirement.
- Surface workflow similarity, shared business context, generic scheduling, generic CRUD, or merely being in the same broad technology area is not enough for partial; use not_matched when the shared mechanism is weak or absent.
- Do not choose not_matched only because the exact target technology or phrase is absent. If the Evidence concretely demonstrates a transferable core capability, use partial.
- A candidate marked relevanceTier=related is only a retrieval signal that it is worth judging; it is not proof by itself and does not force partial.
- partial must cite the real candidate evidenceIds that make it relevant.
- not_matched must return an empty evidenceIds list.
- Never invent evidenceIds, skills, years of experience, education, employers, responsibilities, or achievements.
- Do not output or change overall Eligibility, recommendation, ranking, probability, or score. Deterministic Eligibility is owned by another gate.

Calibration examples:
- Requirement: 会用 Python 或 Bash 做实验室脚本 | Evidence: 使用 Python 编写台架数据采集脚本 | Verdict: matched | Python 符合语言二选一，台架数据采集脚本明确覆盖实验室用途，无需再证明 Bash。
- Requirement: 会用 Python 或 Bash 做实验室脚本 | Evidence: 使用 Python 和 FastAPI 开发内部应用 | Verdict: partial | 已有 Python 经历，待核对的是实验室脚本用途，而不是 Bash。
- Requirement: 熟悉 MCP 协议 | Evidence: 实现 Agent Function Calling、工具调用和工具集成 | Verdict: partial | shared core mechanism: tool invocation/integration, but no explicit MCP.
- Requirement: 熟悉 Kafka 消费者模型 | Evidence: 使用 RabbitMQ 实现异步消费、重试和死信队列 | Verdict: partial | shared core mechanism: asynchronous messaging and consumer reliability semantics.
- Requirement: 熟悉 Kafka 消费者模型 | Evidence: 使用 cron 定时执行批处理任务并发送结果 | Verdict: not_matched | surface workflow similarity only: scheduled processing is not message-consumer semantics.
- Requirement: 熟悉 React Native | Evidence: 使用 React 开发复杂 Web 应用 | Verdict: partial | shared core mechanism: React component/state model, but no mobile runtime evidence.
- Requirement: 熟悉 Redis 缓存设计 | Evidence: 使用 localStorage 保存浏览器偏好 | Verdict: not_matched | storage adjacency alone does not demonstrate cache-server design semantics.
- Requirement: 精通 Java | Evidence: 使用 Java 开发订单服务并负责线上问题排查 | Verdict: matched | explicit Java implementation evidence.

Return no prose outside the strict schema.
"""
