"""Semantic Match workflow: trusted facts → provider judgment → guarded result + Trace."""
from __future__ import annotations

import json
import re
from collections.abc import Callable
from datetime import date
from hashlib import sha256
from time import perf_counter
from unicodedata import normalize
from uuid import uuid4

from app.application.evidence_retrieval.strategy import RETRIEVAL_VERSION
from app.application.eligibility import JobEligibilityResult, RequirementFitStatus
from app.application.eligibility.evaluator import (
    requires_proficiency,
    requires_three_production_agents,
    specialty_experience_topic,
)
from app.application.evidence_retrieval import (
    EvidenceRelevanceTier,
    JobEvidenceRetrievalResult,
)
from app.application.semantic_match.call_boundary import (
    needs_semantic_model, semantic_requirement_input, semantic_input_payload,
)
from app.application.ports.semantic_matcher import AbstractSemanticMatcher
from app.application.ports.trace_unit_of_work import AbstractTraceUnitOfWork
from app.application.semantic_match.errors import (
    InvalidSemanticMatcherOutputError,
    SemanticMatcherFailedError,
    SemanticMatcherUnavailableError,
    SemanticMatchInputsNotReadyError,
)
from app.application.semantic_match.models import (
    JobSemanticMatchResult,
    SemanticAssessmentSource,
    SemanticMatchOutput,
    SemanticMatchVerdict,
    SemanticRequirementAssessment,
    SemanticRequirementInput,
)
from app.application.tracing import TraceWrite
from app.domain.career_context import EvidenceType
from app.domain.job_requirements import RequirementType

TraceUnitOfWorkFactory = Callable[[], AbstractTraceUnitOfWork]

MATCHER_VERSION = "semantic-match-v3"
PROMPT_VERSION = "semantic-match-v8"
_CITATION_LABEL = re.compile(r"(?<![A-Za-z0-9_])E[0-9]{2,}(?![A-Za-z0-9_])")

# Only the anchored four-part clause seen in the BOSS regression. The
# alternative belongs to the language list, not to the three requirements after it.
_TECHNICAL_CONJUNCTION = re.compile(
    r"^(?:\d+[、.．)）]\s*)?(?:掌握|会用|熟悉)\s*至少一[门种]\s*(?:主流)?编程语言\s*[，,]\s*"
    r"(?:如|例如)\s*(?P<languages>[a-z0-9+#.\s、/／]+?)(?:等)?\s*[，,]\s*"
    r"熟悉\s*Web\s*开发框架\s*[，,]\s*"
    r"(?:能够|能)(?:高效地)?(?:进行)?\s*前后端开发(?:工作)?\s*[，,]\s*"
    r"具备(?:良好的)?\s*数据结构(?:和|与|及)算法(?:基础)?\s*[。；;.]*$",
    re.IGNORECASE,
)
_NON_PRACTICE = re.compile(
    r"没有|未|无需|无须|并非|不是|不(?:曾|会|能|具备|需要|负责|参与|涉及)|无(?:实际|相关|项目|经验)|"
    r"仅(?:了解|学习|列出)|计划|教程|培训|\b(?:not|never|no|tutorial|training)\b",
    re.IGNORECASE,
)
_PRACTICAL_USE = re.compile(
    r"(?:使用|采用|利用|基于|用)\s*(?P<tools>[^。；;，,：:]{1,64}?)\s*(?:开发(?!\s*框架)|实现|构建|编写|维护|搭建)",
    re.IGNORECASE,
)
_WEB_FRAMEWORK = re.compile(
    r"(?<![a-z0-9_])(?:Flask|FastAPI|Django|Spring\s+Boot)(?![a-z0-9_])|Web\s*开发框架", re.IGNORECASE,
)
_WORK = r"(?:负责|完成|实现|开发|编写|维护|构建|设计)(?:了|过)?\s*"
_BACKEND_API = r"(?:开发|实现|编写|维护)(?:[、并]维护)?\s*(?:内部|后端|服务端)?\s*(?:REST\s*)?API\b"
# Two conjunctive Agent responsibilities; never infer one part from the others.
_AGENT_ORCHESTRATION = re.compile(r"工具调用编排.{0,12}任务规划", re.IGNORECASE)
_AGENT_RELEASE = re.compile(r"RAG[、,，]\s*Function[ -]?Calling[、,，]\s*多轮对话.{0,32}落地上线", re.IGNORECASE)
_PRODUCTION_DELIVERY = re.compile(
    r"^项目[:：](?P<name>[^。;；,，\n:：]{1,64})[;；]\s*"
    r"(?P<day>\d{4}-\d{2}-\d{2})\s*(?:独立|主导)交付(?:在)?"
    r"生产(?:环境)?运行的(?:AI\s*)?(?:智能体|Agent)[,，;；]\s*"
    r"(?:实现|支持)(?:了)?\s*(?P<capabilities>[^。.!?！？;；\n]+)(?:[。.]|$)",
    re.IGNORECASE,
)
_AGENT_CAPABILITIES = {"工具调用", "多步推理", "状态管理"}
_AMBIGUOUS_DELIVERY = re.compile(r"试点|原型|作品集|演示|同一项目|同项目|子模块|未上线|未投产|未交付|非生产")


def _cited_production_project_count(requirement: SemanticRequirementInput, cited: tuple[str, ...]) -> int:
    # Only count explicit one-project records, not aggregate claims or capabilities from other projects.
    today = date.today()
    day = 28 if (today.month, today.day) == (2, 29) else today.day
    earliest = today.replace(year=today.year - 2, day=day)
    projects: set[str] = set()
    for item in requirement.candidates:
        if item.evidence_id not in cited or item.evidence_type is not EvidenceType.PROJECT:
            continue
        summary = normalize("NFKC", item.summary).strip()
        delivery = _PRODUCTION_DELIVERY.match(summary)
        if not delivery or _AMBIGUOUS_DELIVERY.search(summary) or _NON_PRACTICE.search(summary):
            continue
        capabilities = set(re.split(r"[、,，和及与]+", re.sub(r"\s+", "", delivery["capabilities"])))
        if not _AGENT_CAPABILITIES.issubset(capabilities):
            continue
        try:
            delivered = date.fromisoformat(delivery["day"])
        except ValueError:
            continue
        if earliest <= delivered <= today:
            name = "".join(ch for ch in delivery["name"].casefold() if ch.isalnum())
            if name:
                projects.add(name)
    return len(projects)


def _unverified_technical_parts(
    requirement: SemanticRequirementInput, evidence_ids: tuple[str, ...],
) -> tuple[str, ...]:
    match = _TECHNICAL_CONJUNCTION.fullmatch(requirement.original_text.strip())
    orchestration = requirement.type is RequirementType.RESPONSIBILITY and _AGENT_ORCHESTRATION.search(requirement.original_text)
    agent_release = requirement.type is RequirementType.RESPONSIBILITY and _AGENT_RELEASE.search(requirement.original_text)
    if not (match or orchestration or agent_release):
        return ()
    # Neither candidate metadata nor the provider's explanation proves practice.
    # Require an explicit action in the cited evidence itself.
    clauses = tuple(clause for item in requirement.candidates if item.evidence_id in evidence_ids
                    for clause in re.split(r"[。；;！？!?，,\n]", item.summary) if not _NON_PRACTICE.search(clause))
    def proves(pattern: str) -> bool:
        return any(re.search(pattern, clause, re.IGNORECASE) for clause in clauses)

    if orchestration:
        return tuple(label for label, pattern in (
            ("工具调用编排", _WORK + r"[^。！？]{0,32}(?:工具调用编排|工具编排)"),
            ("任务规划", _WORK + r"[^。！？]{0,32}任务规划"),
        ) if not proves(pattern))
    if agent_release:
        return tuple(label for label, pattern in (
            ("RAG", r"\bRAG\b|混合检索|检索增强生成"),
            ("Function Calling", _WORK + r"[^。！？]{0,32}(?:\bFunction[ -]?Calling\b|函数调用|工具调用)"),
            ("多轮对话", _WORK + r"[^。！？]{0,32}多轮对话"),
            ("智能体上线", r"(?:智能体|\bAgent\b)[^。！？]{0,40}上线|上线[^。！？]{0,40}(?:智能体|\bAgent\b)"),
        ) if not proves(pattern))
    assert match is not None
    applied_tools = tuple(hit["tools"] for clause in clauses for hit in _PRACTICAL_USE.finditer(clause))
    languages = re.split(r"\s*[、/／]\s*", match["languages"].strip())
    # “如” introduces examples, not an exhaustive whitelist. An explicitly
    # described use of another programming language also counts.
    language_proven = any("编程语言" in tools or any(
        re.search(rf"(?<![a-z0-9_+#.]){re.escape(language)}(?![a-z0-9_+#.])", tools, re.IGNORECASE)
        for language in languages if language
    ) for tools in applied_tools)
    framework_proven = any(_WEB_FRAMEWORK.search(tools) for tools in applied_tools)

    full_stack = proves(_WORK + r"(?:前后端|全栈)(?:开发|功能|应用|系统)")
    frontend = full_stack or proves(_WORK + r"前端(?:开发|页面|组件|交互|功能)")
    backend = full_stack or proves(_WORK + r"后端(?:开发|服务|接口|功能)") or proves(_BACKEND_API)
    structures_and_algorithms = proves(_WORK + r"数据结构(?:和|与|及|、)算法")
    return tuple(label for label, verified in (
        ("编程语言", language_proven), ("Web 开发框架", framework_proven),
        ("前端开发", frontend), ("后端开发", backend),
        ("数据结构", structures_and_algorithms or proves(_WORK + r"数据结构")),
        ("算法", structures_and_algorithms or proves(_WORK + r"算法")),
    ) if not verified)


class SemanticMatchWorkflow:
    """Let a provider assess candidate Evidence without overriding Eligibility."""

    def __init__(
        self,
        *,
        matcher: AbstractSemanticMatcher,
        trace_uow_factory: TraceUnitOfWorkFactory,
    ) -> None:
        self._matcher = matcher
        self._trace_uow_factory = trace_uow_factory

    def execute(
        self,
        *,
        eligibility: JobEligibilityResult,
        evidence: JobEvidenceRetrievalResult,
        assess_all: bool = False,
    ) -> JobSemanticMatchResult:
        self._validate_input_identity(eligibility=eligibility, evidence=evidence)
        evidence_by_requirement = {
            item.requirement_id: item for item in evidence.requirements
        }
        deterministic: dict[str, SemanticRequirementAssessment] = {}
        provider_inputs: list[SemanticRequirementInput] = []

        for item in eligibility.requirements:
            candidate_set = evidence_by_requirement[item.requirement_id]
            if assess_all:
                provider_inputs.append(semantic_requirement_input(item, candidate_set.candidates))
                continue
            if item.status is RequirementFitStatus.MATCHED:
                deterministic[item.requirement_id] = SemanticRequirementAssessment(
                    requirement_id=item.requirement_id,
                    requirement_index=item.requirement_index,
                    type=item.type,
                    importance=item.importance,
                    original_text=item.original_text,
                    normalized_capability=item.normalized_capability,
                    eligibility_status=item.status,
                    verdict=SemanticMatchVerdict.MATCHED,
                    evidence_ids=item.evidence_ids,
                    profile_fact_refs=item.profile_fact_refs,
                    reason=(
                        "确定性 Eligibility 已有直接证据或已确认 Profile 事实，"
                        "无需模型再次判断。"
                    ),
                    source=SemanticAssessmentSource.DETERMINISTIC,
                    candidate_count=len(candidate_set.candidates),
                )
                continue

            if not needs_semantic_model(item.status, candidate_set.candidates):
                deterministic[item.requirement_id] = SemanticRequirementAssessment(
                    requirement_id=item.requirement_id,
                    requirement_index=item.requirement_index,
                    type=item.type,
                    importance=item.importance,
                    original_text=item.original_text,
                    normalized_capability=item.normalized_capability,
                    eligibility_status=item.status,
                    verdict=SemanticMatchVerdict.NOT_MATCHED,
                    evidence_ids=(),
                    profile_fact_refs=item.profile_fact_refs,
                    reason="没有检索到可供语义判断的已确认职业证据。",
                    source=SemanticAssessmentSource.DETERMINISTIC,
                    candidate_count=len(candidate_set.candidates),
                )
                continue

            provider_inputs.append(semantic_requirement_input(item, candidate_set.candidates))

        if not provider_inputs:
            return self._build_result(
                eligibility=eligibility,
                assessments=deterministic,
                model=None,
                trace_run_id=None,
                provider_calls=0,
                trace_runs_created=0,
            )

        run_id = f"run_{uuid4().hex}"
        started = perf_counter()
        model = self._matcher.model_name
        output: SemanticMatchOutput | None = None
        input_tokens: int | None = None
        output_tokens: int | None = None

        try:
            result = self._matcher.match(tuple(provider_inputs))
            model = result.model
            input_tokens = result.input_tokens
            output_tokens = result.output_tokens
            output = result.output
            deterministic.update(self.review_assessments(
                eligibility=eligibility, provider_inputs=tuple(provider_inputs), output=output, assess_all=assess_all,
            ))
        except (
            SemanticMatcherUnavailableError,
            SemanticMatcherFailedError,
            InvalidSemanticMatcherOutputError,
        ) as error:
            error.run_id = run_id
            self._record_trace(
                run_id=run_id,
                eligibility=eligibility,
                provider_inputs=tuple(provider_inputs),
                model=model,
                output=output,
                latency_ms=self._elapsed_ms(started),
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                error=str(error),
            )
            raise
        except Exception as error:
            wrapped = SemanticMatcherFailedError(
                "Semantic matcher failed before producing usable output",
                run_id=run_id,
            )
            self._record_trace(
                run_id=run_id,
                eligibility=eligibility,
                provider_inputs=tuple(provider_inputs),
                model=model,
                output=output,
                latency_ms=self._elapsed_ms(started),
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                error=f"{type(error).__name__}: unexpected semantic matcher error",
            )
            raise wrapped from error

        self._record_trace(
            run_id=run_id,
            eligibility=eligibility,
            provider_inputs=tuple(provider_inputs),
            model=model,
            output=output,
            latency_ms=self._elapsed_ms(started),
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            error=None,
        )
        return self._build_result(
            eligibility=eligibility,
            assessments=deterministic,
            model=model,
            trace_run_id=run_id,
            provider_calls=1,
            trace_runs_created=1,
        )

    @staticmethod
    def review_assessments(
        *, eligibility: JobEligibilityResult, provider_inputs: tuple[SemanticRequirementInput, ...],
        output: SemanticMatchOutput, assess_all: bool,
    ) -> dict[str, SemanticRequirementAssessment]:
        """Validate attribution first; only then reconcile the judgments with confirmed facts."""
        SemanticMatchWorkflow._validate_provider_output(provider_inputs, output)
        reviewed: dict[str, SemanticRequirementAssessment] = {}
        labels = {}
        for row in provider_inputs:
            for candidate in row.candidates:
                labels.setdefault(candidate.evidence_id, f"E{len(labels) + 1:02d}")
        provider_by_requirement = {item.requirement_id: item for item in output.assessments}
        eligibility_by_requirement = {
            item.requirement_id: item for item in eligibility.requirements
        }
        for requirement_input in provider_inputs:
            provider_item = provider_by_requirement[requirement_input.requirement_id]
            eligibility_item = eligibility_by_requirement[requirement_input.requirement_id]
            # Valid IDs establish provenance, not skill level. Only the
            # deterministic check uses a confirmed, evidence-linked skill level.
            cap_proficiency = (
                requires_proficiency(eligibility_item.original_text) and bool(provider_item.evidence_ids)
            )
            verdict = provider_item.verdict
            reason = provider_item.reason.strip()
            direct = any(
                c.relevance_tier is EvidenceRelevanceTier.DIRECT and c.evidence_id in provider_item.evidence_ids
                for c in requirement_input.candidates
            )
            if verdict is SemanticMatchVerdict.MATCHED and not direct:
                if not assess_all:
                    raise InvalidSemanticMatcherOutputError(
                        f"Semantic Match {requirement_input.requirement_id} related-only Evidence cannot be promoted to matched."
                    )
                verdict = SemanticMatchVerdict.PARTIAL
                reason = "引用的经历只能证明相关经验，还需核实是否直接满足这条要求。"
            if assess_all:
                # Labels are local to one request. Do not display implicit references
                # to unrelated examples, or treat them as part of the citation list.
                mentioned = set(_CITATION_LABEL.findall(reason))
                allowed = {labels[k] for k in provider_item.evidence_ids}
                if mentioned - allowed:
                    if verdict is SemanticMatchVerdict.MATCHED:
                        verdict = SemanticMatchVerdict.PARTIAL
                    # Keep only independently cited clauses. Never remove just the
                    # wrong label and leave the unsupported claim in the report.
                    kept = [
                        _CITATION_LABEL.sub("", clause).strip()
                        for clause in re.findall(r"[^。；！？]+[。；！？]?", reason)
                        if (refs := set(_CITATION_LABEL.findall(clause))) and refs <= allowed
                    ]
                    reason = "".join(kept).rstrip("；。")
                    reason = (reason + "。" if reason else "") + "部分说明缺少对应引用，已隐藏。请核实这条要求。"
                elif mentioned:
                    reason = _CITATION_LABEL.sub("", reason).strip()
                    reason = reason or "请对照引用的经历核实。"
            if requires_three_production_agents(eligibility_item.original_text):
                count = _cited_production_project_count(requirement_input, provider_item.evidence_ids)
                if count < 3:
                    verdict = (SemanticMatchVerdict.PARTIAL if provider_item.evidence_ids
                               else SemanticMatchVerdict.NOT_MATCHED)
                    reason = (f"本次引用仅能核实 {count} 项符合时间、职责与生产能力条件的独立智能体交付，"
                              "不能据此认定达到三项，也不能据此认定未做过。")
                elif verdict is not SemanticMatchVerdict.MATCHED:
                    reason = "三项交付有可引用的时间、职责与能力证据；整条要求仍待核实。"
                else:
                    reason = "三项独立生产智能体交付有可引用的时间、职责与能力证据；实际交付与复盘仍可人工核对。"
            elif specialty_experience_topic(eligibility_item.original_text) is not None:
                if provider_item.evidence_ids:
                    verdict = SemanticMatchVerdict.PARTIAL
                    reason = "引用的经历可作相关线索，但不能核实是否达到岗位要求的专项年限。"
                else:
                    reason = "当前没有可用于核实专项年限的引用，不能据此认定不满足。"
            elif cap_proficiency:
                verdict = SemanticMatchVerdict.PARTIAL
                reason = "已有引用只能作为相关线索，不能证明岗位要求的熟练程度。"
            elif verdict is SemanticMatchVerdict.MATCHED or (
                provider_item.evidence_ids and eligibility_item.type is RequirementType.RESPONSIBILITY
            ):
                unverified = _unverified_technical_parts(requirement_input, provider_item.evidence_ids)
                if unverified:
                    verdict = SemanticMatchVerdict.PARTIAL
                    reason = f"这条要求需同时满足多项条件；当前引用尚不能核实{'、'.join(unverified)}，不能据此判定整条要求已满足。"
            cited_ids = provider_item.evidence_ids
            if assess_all and eligibility_item.status is RequirementFitStatus.MISSING:
                verdict, cited_ids = SemanticMatchVerdict.NOT_MATCHED, ()
                reason = "明确冲突：" + eligibility_item.reason
            elif assess_all and eligibility_item.status is RequirementFitStatus.MATCHED:
                verdict, cited_ids = SemanticMatchVerdict.MATCHED, eligibility_item.evidence_ids
                reason = "已核实：" + eligibility_item.reason
            reviewed[requirement_input.requirement_id] = SemanticRequirementAssessment(
                requirement_id=eligibility_item.requirement_id,
                requirement_index=eligibility_item.requirement_index,
                type=eligibility_item.type,
                importance=eligibility_item.importance,
                original_text=eligibility_item.original_text,
                normalized_capability=eligibility_item.normalized_capability,
                eligibility_status=eligibility_item.status,
                verdict=verdict,
                evidence_ids=cited_ids,
                profile_fact_refs=eligibility_item.profile_fact_refs,
                reason=reason,
                source=(SemanticAssessmentSource.DETERMINISTIC if assess_all and eligibility_item.status is not RequirementFitStatus.CONDITIONAL
                        else SemanticAssessmentSource.PROVIDER),
                candidate_count=len(requirement_input.candidates),
            )
        return reviewed

    @staticmethod
    def _validate_input_identity(
        *,
        eligibility: JobEligibilityResult,
        evidence: JobEvidenceRetrievalResult,
    ) -> None:
        if (
            eligibility.job_id != evidence.job_id
            or eligibility.profile_id != evidence.profile_id
            or eligibility.profile_version != evidence.profile_version
            or eligibility.extraction_id != evidence.extraction_id
        ):
            raise SemanticMatchInputsNotReadyError(
                "Semantic Match inputs do not share the same frozen Profile and Requirement identities."
            )
        eligibility_ids = [item.requirement_id for item in eligibility.requirements]
        evidence_ids = [item.requirement_id for item in evidence.requirements]
        if eligibility_ids != evidence_ids:
            raise SemanticMatchInputsNotReadyError(
                "Semantic Match Eligibility and Evidence Retrieval requirement sets differ."
            )

    @staticmethod
    def _validate_provider_output(
        requirements: tuple[SemanticRequirementInput, ...],
        output: SemanticMatchOutput,
    ) -> None:
        expected_ids = [item.requirement_id for item in requirements]
        actual_ids = [item.requirement_id for item in output.assessments]
        if len(actual_ids) != len(set(actual_ids)):
            raise InvalidSemanticMatcherOutputError(
                "Semantic Match output contains duplicate requirementId values."
            )
        if actual_ids != expected_ids:
            raise InvalidSemanticMatcherOutputError(
                "Semantic Match output must contain each requested requirement exactly once and in order."
            )

        inputs_by_id = {item.requirement_id: item for item in requirements}
        for assessment in output.assessments:
            if not assessment.reason.strip():
                raise InvalidSemanticMatcherOutputError(
                    f"Semantic Match {assessment.requirement_id} must include a reason."
                )
            if len(assessment.evidence_ids) != len(set(assessment.evidence_ids)):
                raise InvalidSemanticMatcherOutputError(
                    f"Semantic Match {assessment.requirement_id} contains duplicate evidenceIds."
                )
            requirement = inputs_by_id[assessment.requirement_id]
            candidates = {item.evidence_id: item for item in requirement.candidates}
            unknown = [item for item in assessment.evidence_ids if item not in candidates]
            if unknown:
                raise InvalidSemanticMatcherOutputError(
                    f"Semantic Match {assessment.requirement_id} cites Evidence outside retrieved candidates."
                )
            if assessment.verdict is SemanticMatchVerdict.NOT_MATCHED:
                if assessment.evidence_ids:
                    raise InvalidSemanticMatcherOutputError(
                        f"Semantic Match {assessment.requirement_id} not_matched must not cite supporting Evidence."
                    )
                continue
            if not assessment.evidence_ids:
                raise InvalidSemanticMatcherOutputError(
                    f"Semantic Match {assessment.requirement_id} {assessment.verdict.value} requires Evidence."
                )

    @staticmethod
    def _build_result(
        *,
        eligibility: JobEligibilityResult,
        assessments: dict[str, SemanticRequirementAssessment],
        model: str | None,
        trace_run_id: str | None,
        provider_calls: int,
        trace_runs_created: int,
    ) -> JobSemanticMatchResult:
        ordered = tuple(assessments[item.requirement_id] for item in eligibility.requirements)
        return JobSemanticMatchResult(
            job_id=eligibility.job_id,
            profile_id=eligibility.profile_id,
            profile_version=eligibility.profile_version,
            extraction_id=eligibility.extraction_id,
            eligibility=eligibility.eligibility,
            search_intent_id=eligibility.search_intent_id,
            search_intent_version=eligibility.search_intent_version,
            preference_checks=eligibility.preference_checks,
            preference_fingerprint=eligibility.preference_fingerprint,
            assessments=ordered,
            matched_count=sum(item.verdict is SemanticMatchVerdict.MATCHED for item in ordered),
            partial_count=sum(item.verdict is SemanticMatchVerdict.PARTIAL for item in ordered),
            not_matched_count=sum(
                item.verdict is SemanticMatchVerdict.NOT_MATCHED for item in ordered
            ),
            matcher_version=MATCHER_VERSION,
            prompt_version=PROMPT_VERSION,
            model=model,
            trace_run_id=trace_run_id,
            provider_calls=provider_calls,
            trace_runs_created=trace_runs_created,
        )

    def _record_trace(
        self,
        *,
        run_id: str,
        eligibility: JobEligibilityResult,
        provider_inputs: tuple[SemanticRequirementInput, ...],
        model: str,
        output: SemanticMatchOutput | None,
        latency_ms: int,
        input_tokens: int | None,
        output_tokens: int | None,
        error: str | None,
    ) -> None:
        serialized_input = _provider_input_dict(provider_inputs)
        with self._trace_uow_factory() as uow:
            uow.traces.add(
                TraceWrite(
                    run_id=run_id,
                    capability="semantic_match",
                    version=MATCHER_VERSION,
                    model=model,
                    prompt_version=PROMPT_VERSION,
                    input_refs={
                        "retrievalVersion": RETRIEVAL_VERSION,
                        "jobId": eligibility.job_id,
                        "profileId": eligibility.profile_id,
                        "profileVersion": eligibility.profile_version,
                        "extractionId": eligibility.extraction_id,
                        "searchIntentId": eligibility.search_intent_id,
                        "searchIntentVersion": eligibility.search_intent_version,
                        "requirementIds": [item.requirement_id for item in provider_inputs],
                        "candidateEvidenceIds": [
                            candidate.evidence_id
                            for item in provider_inputs
                            for candidate in item.candidates
                        ],
                        "inputSha256": sha256(
                            json.dumps(
                                serialized_input,
                                ensure_ascii=False,
                                sort_keys=True,
                            ).encode("utf-8")
                        ).hexdigest(),
                    },
                    output=_semantic_output_dict(output) if output is not None else None,
                    latency_ms=latency_ms,
                    input_tokens=input_tokens,
                    output_tokens=output_tokens,
                    error=error,
                )
            )
            uow.commit()

    @staticmethod
    def _elapsed_ms(started: float) -> int:
        return max(0, round((perf_counter() - started) * 1000))


def _provider_input_dict(
    requirements: tuple[SemanticRequirementInput, ...],
) -> dict[str, object]:
    return semantic_input_payload(requirements)


def _semantic_output_dict(output: SemanticMatchOutput) -> dict[str, object]:
    return {
        "assessments": [
            {
                "requirementId": item.requirement_id,
                "verdict": item.verdict.value,
                "evidenceIds": list(item.evidence_ids),
                "reason": item.reason,
            }
            for item in output.assessments
        ]
    }
