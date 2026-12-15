"""Deterministic grounding tests for Profile Extraction output."""
from __future__ import annotations

from dataclasses import replace

import pytest

from app.application.profile_extraction import (
    InvalidProfileExtractorOutputError,
    ProfileExtractionOutput,
    ProposedEvidence,
    ProposedSkill,
)
from app.application.profile_extraction.validation import (
    recover_partial_profile_output,
    validate_profile_extraction_output,
)
from app.domain.career_context import EvidenceType, SkillLevel


def _output(evidence_span: str) -> ProfileExtractionOutput:
    return ProfileExtractionOutput(
        headline="AI 产品经理",
        years_of_experience=8,
        evidence=(
            ProposedEvidence(
                key="ahoy_design",
                type=EvidenceType.PROJECT,
                summary="主导 AI Agent 协作产品方案设计",
                source="resume",
                evidence_span=evidence_span,
            ),
        ),
        skills=(
            ProposedSkill(
                name="AI Agent",
                level=SkillLevel.STRONG,
                evidence_keys=("ahoy_design",),
            ),
        ),
        warnings=(),
    )


def test_unique_markdown_formatting_difference_is_aligned_to_exact_source_span() -> None:
    resume = (
        "## 项目经历\n"
        "- **主导 AI Agent 协作产品从 0 到 1 方案设计**，定义 Popeye AI Chat、"
        "Chat-to-Task 等核心场景。"
    )
    model_span = (
        "主导 AI Agent 协作产品从 0 到 1 方案设计，定义 Popeye AI Chat、"
        "Chat-to-Task 等核心场景。"
    )

    result = validate_profile_extraction_output(resume, _output(model_span))

    repaired = result.evidence[0].evidence_span
    assert repaired == (
        "**主导 AI Agent 协作产品从 0 到 1 方案设计**，定义 Popeye AI Chat、"
        "Chat-to-Task 等核心场景。"
    )
    assert repaired in resume


def test_unique_whitespace_difference_is_aligned_to_exact_source_span() -> None:
    resume = "项目成果：负责跨团队\n协同交付，并完成上线验证。"

    result = validate_profile_extraction_output(
        resume,
        _output("负责跨团队协同交付，并完成上线验证。"),
    )

    assert result.evidence[0].evidence_span == "负责跨团队\n协同交付，并完成上线验证。"


def test_ambiguous_formatting_alignment_remains_fail_closed() -> None:
    resume = "**AI** Agent 方案落地；另一个项目同样完成 **AI** Agent 方案落地。"

    with pytest.raises(
        InvalidProfileExtractorOutputError,
        match="does not occur",
    ):
        validate_profile_extraction_output(resume, _output("AI Agent 方案落地"))


def test_semantic_rewrite_is_not_treated_as_formatting_alignment() -> None:
    resume = "主导 AI Agent 协作产品方案设计，并完成上线验证。"

    with pytest.raises(
        InvalidProfileExtractorOutputError,
        match="does not occur",
    ):
        validate_profile_extraction_output(
            resume,
            _output("负责 AI Agent 协作产品方案设计，并完成上线验证。"),
        )


def test_local_recovery_drops_unanchored_experiences_and_dependent_skills() -> None:
    span = "用 Python 将每周的报表流程自动化"
    good = _output(span)
    missing = replace(good.evidence[0], key="invented", evidence_span="主导上线智能客服")
    tied = replace(good.skills[0], name="Agent 上线", evidence_keys=("ahoy_design", "invented"))
    mixed = replace(good, evidence=(*good.evidence, missing), skills=(*good.skills, tied))

    with pytest.raises(InvalidProfileExtractorOutputError, match="does not occur"):
        validate_profile_extraction_output(span, mixed)
    recovered, evidence_count, skill_count = recover_partial_profile_output(span, mixed)
    assert (evidence_count, skill_count) == (1, 1)
    assert [(item.key, item.summary, item.evidence_span) for item in recovered.evidence] == [
        ("ahoy_design", span, span)
    ]
    assert recovered.skills == good.skills

    without_skills, _, _ = recover_partial_profile_output(span, replace(mixed, skills=(tied,)))
    assert without_skills.skills == ()

    with pytest.raises(InvalidProfileExtractorOutputError, match="unknown Evidence"):
        recover_partial_profile_output(span, replace(mixed, skills=(replace(tied, evidence_keys=("invented", "unknown")),)))
    with pytest.raises(InvalidProfileExtractorOutputError, match="no evidenceSpan"):
        recover_partial_profile_output("完全不同的原始简历", mixed)
    with pytest.raises(InvalidProfileExtractorOutputError, match="duplicate Evidence key"):
        recover_partial_profile_output(span, replace(mixed, evidence=(*mixed.evidence, missing)))


def test_local_draft_retains_two_specialty_durations_for_review_when_model_omits_them() -> None:
    span = "维护内部检索与问答工具"
    first = "3 年+ AI Agent & RAG 实践"
    second = "近 3 年聚焦 **Agent 与 AI 应用开发**"
    resume = f"# 系统工程师 ｜ {first}\n- **跨团队研发背景：** 9 年分布式系统研发经验，{second}。\n- {span}"

    proposal, omitted_evidence, omitted_skills = recover_partial_profile_output(resume, _output(span))

    assert proposal.years_of_experience == 9
    assert any("口径" in warning for warning in proposal.warnings)
    assert any(first in warning for warning in proposal.warnings)
    assert any(second in warning for warning in proposal.warnings)
    assert proposal.evidence == _output(span).evidence
    assert (omitted_evidence, omitted_skills) == (0, 0)


def test_local_draft_does_not_promote_approximate_specialty_to_total_or_verified_years() -> None:
    span = "近3年专注AI应用开发"
    work = "为内部工具实现日常报表"
    original = _output(work)
    invented = replace(original.evidence[0], summary="已满 3 年 AI 应用开发经验")
    parsed = replace(original, headline="AI 专项已满 3 年", years_of_experience=3, evidence=(invented,))

    proposal, *_ = recover_partial_profile_output(f"{span}。\n{work}", parsed)

    assert proposal.years_of_experience is None
    assert "已满" not in proposal.headline
    assert proposal.evidence[0].summary == work
    assert any(span in warning for warning in proposal.warnings)


def test_local_draft_does_not_use_work_dates_or_project_timeline_as_duration_evidence() -> None:
    span = "规划 2 年后启动 AI 试点，先维护数据管线"
    result, *_ = recover_partial_profile_output(f"任职：2021–2024 年。\n{span}。", _output(span))
    assert not result.warnings


def test_local_draft_does_not_strip_negation_from_specialty_duration_quote() -> None:
    span = "实现岗位检索与事后回归"
    resume = f"没有 2 年 AI 开发经验。\n{span}"
    result, *_ = recover_partial_profile_output(resume, _output(span))
    assert result.years_of_experience is None
    assert "专项年限原文：没有 2 年 AI 开发经验" in result.warnings
    assert all("专项年限原文：2 年 AI" not in warning for warning in result.warnings)


def test_local_draft_deduplicates_identical_total_and_defers_conflicting_totals() -> None:
    span = "曾为内部平台编写搜索工具"
    text = f"总研发年限：6 年。\n6 年软件工程经验。\n约 2 年参与 AI 开发。\n{span}"
    result, *_ = recover_partial_profile_output(text, _output(span))
    assert result.years_of_experience == 6
    conflict, *_ = recover_partial_profile_output(f"{text}\n总工作年限：7 年。", _output(span))
    assert conflict.years_of_experience is None
    assert any("总研发年限" in warning for warning in conflict.warnings)


def test_uncovered_project_after_personal_work_is_flagged_not_invented() -> None:
    span = "维护内部检索与问答工具"
    text = (
        f"#### 项目一：文档助手\n- {span}\n## 个人项目\n### 其他工作\n"
        "**2022.05 - 2023.05 ｜ 报表平台** **技术栈：** SQL\n- 开发周报导出\n## 教育经历"
    )
    draft, *_ = recover_partial_profile_output(text, _output(span))
    note, = (w for w in draft.warnings if "段落没有对应" in w)
    assert "报表平台" in note and "文档助手" not in note and "SQL" not in note
    assert not any("报表平台" in e.summary for e in draft.evidence)


def test_review_recovers_explicit_title_education_and_same_bullet_metrics() -> None:
    title = "应用工程师｜Application Engineer"
    school = "示例大学 ｜ 软件工程 ｜ 本科"
    span = "维护内部检索与问答工具"
    bullet = f"- {span}，在 **52 题** 上准确率从 40.5% 提高到 80%。"
    text = f"# 简历\n**{title}** 7 年系统研发经验 ｜ 近 2 年专注 AI 开发\n{bullet}\n## 教育背景\n**{school}**"
    base = _output(span)
    work = replace(base.evidence[0], summary=f"{span}，52 题准确率达 80%。")
    parsed = replace(base, headline="应用工程师，2 年 AI 开发", evidence=(work,))
    proposal, *_ = recover_partial_profile_output(text, parsed)
    assert proposal.headline == title
    assert proposal.evidence[0] == replace(work, evidence_span=bullet)
    education = proposal.evidence[1]
    assert education.type == EvidenceType.EDUCATION
    assert education.summary == education.evidence_span == school
    assert any("原文摘录" in w for w in proposal.warnings)
    assert any("职业定位" in w for w in proposal.warnings)
    again, *_ = recover_partial_profile_output(text, proposal)
    assert again.evidence == proposal.evidence


@pytest.mark.parametrize("body", [
    "培训学校 ｜ 短期培训 ｜ 非本科",
    "示例大学 ｜ 软件工程 ｜ 本科\n示例学院 ｜ 计算机 ｜ 硕士",
    "",
])
def test_review_never_guesses_a_degree_or_borrows_numbers_from_another_bullet(body: str) -> None:
    span = "维护内部检索与问答工具"
    base = _output(span)
    item = replace(base.evidence[0], summary=f"{span}，效率提升 60%。")
    text = f"{span}，效率提升 6%。\n另一个项目提升 60%。\n## 教育经历\n{body}"
    proposal, *_ = recover_partial_profile_output(text, replace(base, evidence=(item,)))
    assert proposal.evidence == (replace(item, summary=span),)
    assert any("教育信息" in w for w in proposal.warnings)
    assert any("数字" in w for w in proposal.warnings)
