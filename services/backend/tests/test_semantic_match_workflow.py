"""Semantic Match workflow tests for non-overriding evidence judgments."""
from __future__ import annotations

from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.application.career_context.models import EvidenceDetail
from app.application.eligibility import (
    EligibilityDecision,
    JobEligibilityResult,
    RequirementEligibilityResult,
    RequirementFitStatus,
)
from app.application.evidence_retrieval import (
    CandidateEvidence,
    EvidenceRelevanceTier,
    EvidenceRetrievalBasis,
    JobEvidenceRetrievalResult,
    RequirementEvidenceCandidates,
)
from app.application.match_report import build_match_report
from app.application.ports.semantic_matcher import AbstractSemanticMatcher
from app.application.semantic_match import (
    InvalidSemanticMatcherOutputError,
    SemanticMatchAssessmentOutput,
    SemanticMatchOutput,
    SemanticMatcherResult,
    SemanticMatchVerdict,
)
from app.db.base import Base
from app.application.semantic_match.authorized import include_confirmed_examples
from app.application.semantic_match.call_boundary import semantic_input_payload, semantic_requirement_input
from app.db.models import TraceSpanORM
from app.domain.career_context import EvidenceType
from app.domain.job_requirements import RequirementImportance, RequirementType
from app.llm.semantic_matchers import FixtureSemanticMatcher
from app.repositories import SqlAlchemyTraceUnitOfWork
from app.workflows.semantic_match import SemanticMatchWorkflow


@pytest.fixture
def session_factory(tmp_path: Path) -> Iterator[sessionmaker[Session]]:
    engine = create_engine(f"sqlite+pysqlite:///{tmp_path / 'semantic-match.db'}")
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    yield factory
    Base.metadata.drop_all(engine)
    engine.dispose()


def _eligibility(
    *,
    status: RequirementFitStatus = RequirementFitStatus.MISSING,
    overall: EligibilityDecision = EligibilityDecision.BLOCKED,
    evidence_ids: tuple[str, ...] = (),
    profile_fact_refs: tuple[str, ...] = (),
) -> JobEligibilityResult:
    item = RequirementEligibilityResult(
        requirement_id="req_mcp",
        requirement_index=0,
        type=RequirementType.SKILL,
        importance=RequirementImportance.MUST_HAVE,
        original_text="熟悉 MCP 协议",
        normalized_capability="MCP",
        status=status,
        evidence_ids=evidence_ids,
        profile_fact_refs=profile_fact_refs,
        reason="deterministic eligibility",
    )
    return JobEligibilityResult(
        job_id="job_1",
        profile_id="profile_1",
        profile_version=3,
        extraction_id="reqrun_1",
        eligibility=overall,
        requirements=(item,),
        matched_count=int(status is RequirementFitStatus.MATCHED),
        conditional_count=int(status is RequirementFitStatus.CONDITIONAL),
        missing_count=int(status is RequirementFitStatus.MISSING),
    )


def _related_retrieval() -> JobEvidenceRetrievalResult:
    candidate = CandidateEvidence(
        evidence_id="ev_tools",
        evidence_key="agent-tools",
        evidence_type=EvidenceType.PROJECT,
        summary="实现 Agent Function Calling、工具调用和工具集成。",
        source="confirmed by user",
        relevance_tier=EvidenceRelevanceTier.RELATED,
        retrieval_basis=EvidenceRetrievalBasis.RELATED_CAPABILITY_HINT,
        matched_terms=("Function Calling", "工具调用", "工具集成"),
        reason="与 MCP 工具生态相关，但不等同于 MCP 经验。",
    )
    requirement = RequirementEvidenceCandidates(
        requirement_id="req_mcp",
        requirement_index=0,
        type=RequirementType.SKILL,
        importance=RequirementImportance.MUST_HAVE,
        original_text="熟悉 MCP 协议",
        normalized_capability="MCP",
        candidates=(candidate,),
    )
    return JobEvidenceRetrievalResult(
        job_id="job_1",
        profile_id="profile_1",
        profile_version=3,
        extraction_id="reqrun_1",
        requirements=(requirement,),
        candidate_count=1,
    )


def test_personal_match_sees_later_projects_once_and_scopes_education() -> None:
    hits = _related_retrieval()
    empty = replace(hits.requirements[0], candidates=())
    school = replace(empty, type=RequirementType.EDUCATION, requirement_id="education")
    jobs = tuple(EvidenceDetail(str(i), str(i), EvidenceType.PROJECT, f"独立完成项目{i}", "resume")
                 for i in range(8))
    degree = EvidenceDetail("d", "degree", EvidenceType.EDUCATION, "软件工程本科", "resume")
    retrieved = include_confirmed_examples(
        replace(hits, requirements=(empty, replace(empty, requirement_id="other"), school, *hits.requirements)),
        (*jobs, degree),
    )
    first, second, education, direct = retrieved.requirements
    assert [c.evidence_id for c in first.candidates] == [j.id for j in jobs]
    assert all(c.relevance_tier == EvidenceRelevanceTier.RELATED for c in first.candidates)
    assert [c.evidence_id for c in education.candidates] == ["d"]
    assert direct.candidates[0] == hits.requirements[0].candidates[0]
    assert [c.evidence_id for c in direct.candidates[1:]] == [j.id for j in jobs]
    assert retrieved.candidate_count == 26
    item = _eligibility().requirements[0]
    payload = semantic_input_payload(tuple(
        semantic_requirement_input(replace(item, requirement_id=r.requirement_id), r.candidates)
        for r in (first, second, education)
    ))
    assert payload["evidence"]["7"]["summary"] == jobs[-1].summary
    assert str(payload).count(jobs[-1].summary) == 1
    assert payload["requirements"][2]["relatedIds"] == ["d"]
    assert payload["requirements"][0]["directIds"] == []
    assert payload["requirements"][0]["relatedIds"] == [j.id for j in jobs]


def _workflow(
    factory: sessionmaker[Session],
    matcher: AbstractSemanticMatcher,
) -> SemanticMatchWorkflow:
    return SemanticMatchWorkflow(
        matcher=matcher,
        trace_uow_factory=lambda: SqlAlchemyTraceUnitOfWork(factory),
    )


@pytest.mark.parametrize(("requirement", "summary", "missing"), [
    ("负责Al Agent智能体的方案设计、链路开发、工具调用编排,任务规划逻辑开发",
     "独立完成智能体应用的全栈研发。", ("工具调用编排", "任务规划")),
    ("基于大模型结合RAG、Function-Calling、多轮对话等能力,搭建业务智能体原型并落地上线",
     "实现混合检索、权限管理与预算限制。计划将智能体上线。", ("Function Calling", "多轮对话", "智能体上线")),
    ("基于大模型结合RAG、Function-Calling、多轮对话等能力,搭建业务智能体原型并落地上线",
     "实现 RAG。实现 Function Calling。开发多轮对话。已上线业务智能体。", ()),
])
def test_agent_responsibility_requires_more_than_full_stack_or_rag(session_factory, requirement, summary, missing):
    eligibility = _eligibility(status=RequirementFitStatus.CONDITIONAL)
    eligibility = replace(eligibility, requirements=(replace(
        eligibility.requirements[0], original_text=requirement, type=RequirementType.RESPONSIBILITY,
    ),))
    retrieval = _related_retrieval()
    group = retrieval.requirements[0]
    proof = replace(group.candidates[0], relevance_tier=EvidenceRelevanceTier.DIRECT, summary=summary)
    retrieval = replace(retrieval, requirements=(replace(
        group, original_text=requirement, type=RequirementType.RESPONSIBILITY, candidates=(proof,),
    ),))
    result = _workflow(session_factory, FixtureSemanticMatcher()).execute(eligibility=eligibility, evidence=retrieval)
    row = result.assessments[0]
    assert row.verdict is (SemanticMatchVerdict.PARTIAL if missing else SemanticMatchVerdict.MATCHED)
    assert all(label in row.reason for label in missing)
    assert row.evidence_ids == (proof.evidence_id,)
    assert row.eligibility_status is RequirementFitStatus.CONDITIONAL


def test_related_mcp_evidence_can_be_partial_but_cannot_override_blocked(
    session_factory: sessionmaker[Session],
) -> None:
    result = _workflow(session_factory, FixtureSemanticMatcher()).execute(
        eligibility=_eligibility(),
        evidence=_related_retrieval(),
    )

    assert result.eligibility is EligibilityDecision.BLOCKED
    assert result.assessments[0].eligibility_status is RequirementFitStatus.MISSING
    assert result.assessments[0].verdict is SemanticMatchVerdict.PARTIAL
    assert result.assessments[0].evidence_ids == ("ev_tools",)
    assert result.assessments[0].profile_fact_refs == ()
    assert result.provider_calls == 1
    assert result.trace_runs_created == 1
    assert result.prompt_version == "semantic-match-v8"
    assert result.trace_run_id is not None

    with session_factory() as session:
        trace = session.get(TraceSpanORM, result.trace_run_id)
        assert trace is not None
        assert trace.capability == "semantic_match"
        assert trace.prompt_version == "semantic-match-v8"
        assert trace.output["assessments"][0]["verdict"] == "partial"
        assert trace.input_refs["jobId"] == "job_1"
        assert trace.input_refs["candidateEvidenceIds"] == ["ev_tools"]
        assert "实现 Agent Function Calling" not in str(trace.input_refs)
        assert trace.error is None


class _OverclaimingMatcher(AbstractSemanticMatcher):
    @property
    def model_name(self) -> str:
        return "overclaiming"

    def match(self, requirements):
        return SemanticMatcherResult(
            output=SemanticMatchOutput(
                assessments=(
                    SemanticMatchAssessmentOutput(
                        requirement_id="req_mcp",
                        verdict=SemanticMatchVerdict.MATCHED,
                        evidence_ids=("ev_tools",),
                        reason="Function Calling is close enough to MCP.",
                    ),
                )
            ),
            model=self.model_name,
        )


@pytest.mark.parametrize(("status", "expected"), [
    (RequirementFitStatus.MATCHED, SemanticMatchVerdict.MATCHED),
    (RequirementFitStatus.CONDITIONAL, SemanticMatchVerdict.PARTIAL),
    (RequirementFitStatus.MISSING, SemanticMatchVerdict.NOT_MATCHED),
])
def test_personal_indirect_claims_are_capped_without_overriding_verified_facts(session_factory, status, expected):
    confirmed = ("ev_tools",) if status is RequirementFitStatus.MATCHED else ()
    eligible = _eligibility(status=status, evidence_ids=confirmed)
    group = _related_retrieval()
    requirement = replace(eligible.requirements[0], type=RequirementType.EDUCATION, original_text="软件工程本科")
    degree = replace(group.requirements[0].candidates[0], evidence_type=EvidenceType.EDUCATION, summary="软件工程本科")
    candidates = replace(group.requirements[0], type=requirement.type, candidates=(degree,))
    result = _workflow(session_factory, _OverclaimingMatcher()).execute(
        eligibility=replace(eligible, requirements=(requirement,)),
        evidence=replace(group, requirements=(candidates,)), assess_all=True,
    )
    row, = result.assessments
    assert row.verdict is expected
    assert row.evidence_ids == (() if status is RequirementFitStatus.MISSING else ("ev_tools",))
    assert row.source.value == ("provider" if status is RequirementFitStatus.CONDITIONAL else "deterministic")
    assert "close enough" not in row.reason
    with session_factory() as session:
        trace = session.get(TraceSpanORM, result.trace_run_id)
        assert trace.error is None and trace.output["assessments"][0]["verdict"] == "matched"


def test_personal_review_keeps_citations_scoped_and_rejects_unknown_even_for_verified_facts():
    eligibility = _eligibility(status=RequirementFitStatus.CONDITIONAL)
    candidate = replace(_related_retrieval().requirements[0].candidates[0], relevance_tier=EvidenceRelevanceTier.DIRECT)
    inputs = (semantic_requirement_input(eligibility.requirements[0], (candidate,)),)

    def review(reason, ids=("ev_tools",)):
        output = SemanticMatchOutput((SemanticMatchAssessmentOutput(
            "req_mcp", SemanticMatchVerdict.MATCHED, ids, reason,
        ),))
        return SemanticMatchWorkflow.review_assessments(
            eligibility=eligibility, provider_inputs=inputs, output=output, assess_all=True,
        )["req_mcp"]

    assert review("E01 已实现工具调用。").reason == "已实现工具调用。"
    hidden = review("E02 已经全面达标。")
    assert hidden.verdict is SemanticMatchVerdict.PARTIAL and "达标" not in hidden.reason
    mixed = review("E01 已实现工具调用；E01 和 E02 证明有两年经验。已达标。")
    assert mixed.verdict is SemanticMatchVerdict.PARTIAL
    assert mixed.reason.startswith("已实现工具调用。") and "缺少对应引用" in mixed.reason
    assert not any(word in mixed.reason for word in ("E01", "E02", "两年", "达标"))
    eligibility = _eligibility(status=RequirementFitStatus.MATCHED, evidence_ids=("ev_tools",))
    with pytest.raises(InvalidSemanticMatcherOutputError, match="outside retrieved candidates"):
        review("模型引用了错误的经历。", ("unknown",))


def test_related_only_evidence_cannot_be_promoted_to_matched_even_if_provider_overclaims(
    session_factory: sessionmaker[Session],
) -> None:
    with pytest.raises(InvalidSemanticMatcherOutputError) as captured:
        _workflow(session_factory, _OverclaimingMatcher()).execute(
            eligibility=_eligibility(),
            evidence=_related_retrieval(),
        )

    assert captured.value.run_id is not None
    with session_factory() as session:
        trace = session.get(TraceSpanORM, captured.value.run_id)
        assert trace is not None
        assert "related-only" in (trace.error or "")
        assert trace.output["assessments"][0]["verdict"] == "matched"


class _HallucinatingEvidenceMatcher(AbstractSemanticMatcher):
    @property
    def model_name(self) -> str:
        return "hallucinating-evidence"

    def match(self, requirements):
        return SemanticMatcherResult(
            output=SemanticMatchOutput(
                assessments=(
                    SemanticMatchAssessmentOutput(
                        requirement_id="req_mcp",
                        verdict=SemanticMatchVerdict.PARTIAL,
                        evidence_ids=("ev_invented",),
                        reason="invented evidence",
                    ),
                )
            ),
            model=self.model_name,
        )


def test_provider_cannot_cite_evidence_outside_retrieved_candidates(
    session_factory: sessionmaker[Session],
) -> None:
    with pytest.raises(InvalidSemanticMatcherOutputError):
        _workflow(session_factory, _HallucinatingEvidenceMatcher()).execute(
            eligibility=_eligibility(),
            evidence=_related_retrieval(),
        )


class _ShouldNotRunMatcher(AbstractSemanticMatcher):
    @property
    def model_name(self) -> str:
        return "should-not-run"

    def match(self, requirements):
        raise AssertionError("deterministic matched requirements must bypass semantic provider")


def test_deterministic_matched_requirement_bypasses_provider_and_trace(
    session_factory: sessionmaker[Session],
) -> None:
    result = _workflow(session_factory, _ShouldNotRunMatcher()).execute(
        eligibility=_eligibility(
            status=RequirementFitStatus.MATCHED,
            overall=EligibilityDecision.ELIGIBLE,
            evidence_ids=("ev_tools",),
        ),
        evidence=_related_retrieval(),
    )

    assert result.eligibility is EligibilityDecision.ELIGIBLE
    assert result.assessments[0].verdict is SemanticMatchVerdict.MATCHED
    assert result.assessments[0].evidence_ids == ("ev_tools",)
    assert result.provider_calls == 0
    assert result.trace_runs_created == 0
    assert result.trace_run_id is None
    with session_factory() as session:
        assert session.query(TraceSpanORM).count() == 0


def test_preference_context_survives_semantic_workflow_and_report_builder(session_factory) -> None:
    from app.application.search_preferences import evaluate_search_preferences, preference_input_fingerprint
    from .test_eligibility_gate import _intent, _job
    intent, job = _intent(remote_accepted=True), _job()
    eligibility = replace(
        _eligibility(status=RequirementFitStatus.MATCHED, overall=EligibilityDecision.ELIGIBLE,
                     evidence_ids=("ev_tools",)),
        search_intent_id=intent.id, search_intent_version=intent.version,
        preference_checks=evaluate_search_preferences(intent, job),
        preference_fingerprint=preference_input_fingerprint(intent, job),
    )
    result = _workflow(session_factory, _ShouldNotRunMatcher()).execute(
        eligibility=eligibility, evidence=_related_retrieval(),
    )
    report = build_match_report(result)
    assert report.preference_checks == eligibility.preference_checks
    assert report.search_intent_id == intent.id
    assert report.search_intent_version == intent.version
    assert report.preference_fingerprint == eligibility.preference_fingerprint
    assert report.provider_calls == 0


@pytest.mark.parametrize("clause,expected", [
    ("精通 Python/C++/Rust", SemanticMatchVerdict.PARTIAL),
    ("熟练掌握至少一门后端编程语言：Go / Python / Rust / C++", SemanticMatchVerdict.PARTIAL),
    ("熟练使用 Python 实现内部服务", SemanticMatchVerdict.PARTIAL),
    ("熟练运用 Python 维护接口", SemanticMatchVerdict.PARTIAL),
    ("熟悉 Python/Java 至少一种编程语言", SemanticMatchVerdict.MATCHED),
])
def test_boss_project_usage_does_not_prove_expert_level(session_factory, clause, expected):
    eligible = _eligibility(status=RequirementFitStatus.CONDITIONAL, overall=EligibilityDecision.CONDITIONAL)
    eligible = replace(eligible, requirements=(replace(eligible.requirements[0],
        original_text=clause, normalized_capability="Python/C++/Rust"),))
    retrieval = _related_retrieval()
    base = retrieval.requirements[0]
    candidate = replace(base.candidates[0], relevance_tier=EvidenceRelevanceTier.DIRECT,
                        matched_terms=("Python",), summary="使用 Python 开发并维护内部接口。")
    retrieval = replace(retrieval, requirements=(replace(base, original_text=clause,
        normalized_capability="Python/C++/Rust", candidates=(candidate,)),))

    class Overclaims(FixtureSemanticMatcher):
        def match(self, requirements):
            return SemanticMatcherResult(
                output=SemanticMatchOutput(assessments=(SemanticMatchAssessmentOutput(
                    requirement_id=requirements[0].requirement_id, verdict=SemanticMatchVerdict.MATCHED,
                    evidence_ids=(candidate.evidence_id,), reason="项目材料中明确用过 Python。"),)),
                model=self.model_name,
            )

    result = _workflow(session_factory, Overclaims()).execute(eligibility=eligible, evidence=retrieval)
    assessment = result.assessments[0]
    assert assessment.verdict is expected
    assert assessment.evidence_ids == (candidate.evidence_id,)
    if expected is SemanticMatchVerdict.PARTIAL:
        assert "不能证明" in assessment.reason
    else:
        assert assessment.reason == "项目材料中明确用过 Python。"


_COMBINED_TECH_CLAUSE = (
    "掌握至少一门编程语言，如 Python、Java，熟悉 Web 开发框架，"
    "能进行前后端开发，具备数据结构与算法基础。"
)
_PYTHON_API = "使用 Python 和 Flask 开发并维护内部 REST API。"
_OTHER_FACTS = "实现前端页面和交互；实现数据结构和算法。"


@pytest.mark.parametrize("clause,summaries,cited,missing", [
    pytest.param(_COMBINED_TECH_CLAUSE, (_PYTHON_API, _OTHER_FACTS), (0,),
                 ("前端开发", "数据结构", "算法"), id="partial-and-uncited"),
    pytest.param(_COMBINED_TECH_CLAUSE, (_PYTHON_API + "没有实现前后端开发和算法；数据结构仅培训。",),
                 (0,), ("前端开发", "数据结构", "算法"), id="negated"),
    pytest.param(_COMBINED_TECH_CLAUSE, (_PYTHON_API + "技能：前端开发、数据结构、算法。",),
                 (0,), ("前端开发", "数据结构", "算法"), id="skill-list-only"),
    pytest.param(_COMBINED_TECH_CLAUSE, (_PYTHON_API + "完成前端页面；实现数据结构。",),
                 (0,), ("算法",), id="data-structure-does-not-prove-algorithm"),
    pytest.param(_COMBINED_TECH_CLAUSE, ("负责前后端开发；实现数据结构和算法。",),
                 (0,), ("编程语言", "Web 开发框架"), id="missing-language-and-framework"),
    pytest.param(_COMBINED_TECH_CLAUSE, (_PYTHON_API, _OTHER_FACTS), (0, 1), (), id="all-cited"),
    pytest.param(_COMBINED_TECH_CLAUSE,
                 ("使用 Ruby 编程语言和 Web 开发框架构建服务；负责全栈开发；实现数据结构和算法。",),
                 (0,), (), id="language-examples-are-not-exhaustive"),
    pytest.param("掌握至少一门编程语言：Python 或 Java。", (_PYTHON_API,), (0,), (), id="language-or"),
])
def test_compound_technical_requirement_only_matches_if_citations_cover_all_parts(
    session_factory, clause, summaries, cited, missing,
):
    eligible = _eligibility(status=RequirementFitStatus.CONDITIONAL, overall=EligibilityDecision.CONDITIONAL)
    requirement = replace(eligible.requirements[0], type=RequirementType.CONSTRAINT,
                          original_text=clause, normalized_capability=None)
    retrieval = _related_retrieval()
    base = retrieval.requirements[0]
    candidates = tuple(replace(
        base.candidates[0], evidence_id=f"ev_{index}", evidence_key=f"project-{index}", summary=summary,
        relevance_tier=EvidenceRelevanceTier.DIRECT, retrieval_basis=EvidenceRetrievalBasis.EXPLICIT_TEXT_OVERLAP,
    ) for index, summary in enumerate(summaries))
    evidence_ids = tuple(candidates[index].evidence_id for index in cited)

    class ClaimsMatched(FixtureSemanticMatcher):
        def match(self, requirements):
            return SemanticMatcherResult(
                output=SemanticMatchOutput(assessments=(SemanticMatchAssessmentOutput(
                    requirement_id=requirements[0].requirement_id, verdict=SemanticMatchVerdict.MATCHED,
                    evidence_ids=evidence_ids, reason="模型将这条要求判为满足。"),)),
                model=self.model_name,
            )

    result = _workflow(session_factory, ClaimsMatched()).execute(
        eligibility=replace(eligible, requirements=(requirement,)),
        evidence=replace(retrieval, candidate_count=len(candidates), requirements=(replace(
            base, type=requirement.type, original_text=clause, normalized_capability=None, candidates=candidates,
        ),)),
    )
    report = build_match_report(result)
    assessment, = report.requirement_results
    assert assessment.semantic_verdict is (SemanticMatchVerdict.PARTIAL if missing else SemanticMatchVerdict.MATCHED)
    assert assessment.evidence_ids == evidence_ids
    assert assessment.eligibility_status is RequirementFitStatus.CONDITIONAL
    assert report.eligibility is EligibilityDecision.CONDITIONAL
    assert report.matched_requirement_ids == (() if missing else (requirement.requirement_id,))
    assert report.partial_requirement_ids == ((requirement.requirement_id,) if missing else ())
    if missing:
        assert "尚不能核实" in assessment.reason
        assert "尚不能核实" + "、".join(missing) + "，" in assessment.reason
    else:
        assert assessment.reason == "模型将这条要求判为满足。"
    with session_factory() as session:
        trace = session.get(TraceSpanORM, result.trace_run_id)
        assert trace.output["assessments"][0]["verdict"] == "matched"
