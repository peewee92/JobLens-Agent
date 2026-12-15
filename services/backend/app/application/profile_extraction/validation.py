"""Deterministic gates for Profile Extraction proposals."""
from __future__ import annotations
import re
from dataclasses import replace

from app.application.profile_extraction.errors import (
    InvalidProfileExtractorOutputError,
)
from app.application.profile_extraction.models import (
    ProfileExtractionOutput,
    ProposedEvidence,
)
from app.domain.career_context import EvidenceType

_INLINE_MARKDOWN_FORMATTING = frozenset({"*", "`"})
_MIN_FORMAT_ALIGNMENT_CHARS = 8
_CLAUSE_BREAK = re.compile(r"[，,。；;！!？?｜|\r\n]")
_YEAR_COUNT = r"(?<![\d.])(?:\d{1,2}(?:\.\d+)?|[一二两三四五六七八九十]{1,3})"
_DURATION = rf"(?:(?:近|约|大约|将近|接近|至少|已满|满|超过|不低于|逾)\s*)?{_YEAR_COUNT}\s*年(?:[ \t]*(?:[+＋]|以上|左右))?"
_TOPIC = r"(?:(?<![A-Za-z0-9_])(?:AI\s+Agent|AI|Agent|RAG)(?![A-Za-z0-9_])|智能体|人工智能|大模型)"
_TOPICS = rf"{_TOPIC}(?:[ *`]*(?:与|和|及|&|/|、)[ *`]*{_TOPIC}){{0,3}}"
_SCOPE = r"(?:(?:应用|开发|实战|实践|经验|研发|从业|相关|专项|领域|方向|工作)|[ \t*`]){0,24}"
_SPECIALTY_DURATION = re.compile(
    rf"{_DURATION}[ *`]*(?:(?:专注|聚焦|从事|参与|深耕|具备|拥有|的)[ *`]*)?"
    rf"{_TOPICS}{_SCOPE}"
    rf"|{_TOPICS}{_SCOPE}[:：]?[ \t]*{_DURATION}(?![\d后内])",
    re.IGNORECASE,
)
_TOTAL_DURATION = re.compile(
    r"^(?:(?:总(?:工作|研发|从业|工程)(?:年限|经验)|(?:累计|总计)\s*(?:工作|研发|从业|工程)(?:年限|经验))"
    r"\s*[:：]?\s*(?P<labeled>\d{1,2}(?:\.\d+)?)\s*年"
    r"|(?:具备|拥有|累计|总计)?\s*(?P<summary>\d{1,2}(?:\.\d+)?)\s*年[\u4e00-\u9fff]{0,24}"
    r"(?:工作|工程|研发|从业)经验)$"
)
_TOTAL_CONTEXT_LABEL = re.compile(r"^[\u4e00-\u9fff]{0,8}(?:工程|职业|研发|工作)背景[:：]\s*")


def validate_profile_extraction_output(
    resume_text: str,
    output: ProfileExtractionOutput,
) -> ProfileExtractionOutput:
    """Reject unsupported or internally inconsistent facts."""
    validated, _, _ = _validate_profile_output(resume_text, output, allow_partial=False)
    return validated


def recover_partial_profile_output(
    resume_text: str, output: ProfileExtractionOutput,
) -> tuple[ProfileExtractionOutput, int, int]:
    """For interactive review only. Never write recovered excerpts as confirmed facts."""
    validated, omitted_evidence, omitted_skills = _validate_profile_output(resume_text, output, allow_partial=True)
    reviewed = _review_specialty_durations(resume_text, validated)
    return _review_excerpts(resume_text, reviewed), omitted_evidence, omitted_skills


_NUMBER = re.compile(r"(?<![a-zA-Z\d.])\d+(?:\.\d+)?[%+]?")
_PROJECT_HEADING = re.compile(
    r"^[#* \t]*(?:\d{4}[./年]\d{1,2}月?\s*[-—–至~]\s*(?:\d{4}[./年]\d{1,2}月?|至今)\s*[|｜]"
    r"|项目[一二三四五六七八九十\d]+\s*[:：])\s*([^*|｜]{2,80})"
)


def _review_excerpts(text: str, draft: ProfileExtractionOutput) -> ProfileExtractionOutput:
    """Repair citations only with contiguous, unambiguous source text."""
    warnings = list(draft.warnings)
    evidence = []
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    headline = draft.headline
    if headline == "职业背景草稿":
        # A duration in the generated headline was blocked. Only copy an explicit
        # header, not a role inferred from an employer, skill or project later on.
        for line in lines[:2]:
            title = re.match(r"^(?:\*\*([^*]{2,100})\*\*|(?:求职方向|职业定位)[:：]\s*(.{2,100})$)", line)
            if title:
                role = title.group(1) or title.group(2)
                if not re.search(_DURATION, role) and re.search(r"工程师|开发者|经理|设计师|架构师|分析师|Engineer", role, re.I):
                    headline = role
                    warnings.append("模型的职业定位含未核实年限，已改用简历抬头原文，请核对。")
                    break
        if headline == draft.headline:
            warnings.append("未确认职业定位，请编辑后再保存。")

    for item in draft.evidence:
        numbers = set(_NUMBER.findall(item.summary))
        if not numbers.issubset(_NUMBER.findall(item.evidence_span)):
            # Metrics often occur at the end of the same bullet. Never borrow
            # a number from another job or from an ambiguous repeated quote.
            matches = [line for line in lines if item.evidence_span in line]
            if (len(matches) == 1 and len(matches[0]) <= 1000
                    and numbers.issubset(_NUMBER.findall(matches[0]))):
                item = replace(item, evidence_span=matches[0])
            else:
                warnings.append(f"经历 {item.key} 的数字缺少对应原文，已改用原文摘录，请核对。")
                item = replace(item, summary=item.evidence_span)
        evidence.append(item)

    if not any(e.type == EvidenceType.EDUCATION for e in evidence):
        headings = [i for i, line in enumerate(lines) if line.strip("#* ：:") in ("教育背景", "教育经历")]
        if headings:
            i = headings[0] + 1
            row = lines[i].strip("* ") if i < len(lines) else ""
            # Only a single explicit education record. Never infer a degree
            # from a school, course or job requirement.
            if (row and len(headings) == 1 and (i + 1 == len(lines) or lines[i + 1].startswith("#"))
                    and re.fullmatch(r".{1,80}(?:大学|学院|学校)\s*[|｜]\s*[^|｜]{1,80}[|｜]\s*(?:专科|大专|本科|硕士|博士)", row)
                    and all(e.key != "resume-education" for e in evidence)):
                evidence.append(ProposedEvidence("resume-education", EvidenceType.EDUCATION, row, "resume", row))
                warnings.append("模型漏掉了教育经历，已附简历原文摘录，请核对后再保存。")
            else:
                warnings.append("简历有教育信息，但模型未提取。请在详细编辑中核对并补充。")
    # Show uncovered sections for review; a heading alone is not career evidence.
    uncovered = []
    for i, line in enumerate(lines):
        heading = _PROJECT_HEADING.match(line)
        if not heading:
            continue
        end = i + 1
        while end < len(lines) and not (lines[end].startswith("#") or _PROJECT_HEADING.match(lines[end])):
            end += 1
        section = "\n".join(lines[i:end])
        if not any(item.evidence_span in section for item in evidence):
            uncovered.append(heading.group(1).strip())
    if uncovered:
        warnings.append("以下段落没有对应的经历引用，请核对是否需要手动补充：" + "、".join(uncovered[:6]))
    return replace(draft, headline=headline, evidence=tuple(evidence), warnings=tuple(warnings))


def _specialty_duration_quotes(text: str) -> tuple[str, ...]:
    # Preserve the surrounding clause: quoting only the match can silently
    # drop a negation (for example, "没有 2 年 AI 开发经验").
    return tuple(dict.fromkeys(
        clause.strip()
        for clause in _CLAUSE_BREAK.split(text)
        if _SPECIALTY_DURATION.search(clause)
    ))


def _review_specialty_durations(resume_text: str, output: ProfileExtractionOutput) -> ProfileExtractionOutput:
    # Show exact source quotes as review notes, never as facts that are applied to the profile.
    quotes = _specialty_duration_quotes(resume_text)
    headline_has_duration = bool(_specialty_duration_quotes(output.headline))
    evidence_has_duration = tuple(bool(_specialty_duration_quotes(item.summary)) for item in output.evidence)
    if not (quotes or headline_has_duration or any(evidence_has_duration)):
        return output

    totals = {
        float(match.group("labeled") or match.group("summary"))
        for clause in _CLAUSE_BREAK.split(resume_text)
        if not _SPECIALTY_DURATION.search(clause)
        and (match := _TOTAL_DURATION.fullmatch(
            _TOTAL_CONTEXT_LABEL.sub("", clause.replace("*", "").strip(" \t#>`-"))
        ))
    }
    years = next(iter(totals)) if len(totals) == 1 else None
    if len(quotes) > 1:
        note = "简历有多处专项年限表述，口径需人工核对；不要合并成已核实的最低年限。"
    elif quotes:
        note = "专项年限只供核对，不等于总研发年限或已核实的最低年限。"
    else:
        note = "模型给出的专项年限没有可核对的原文，未采用。"
    warnings = [note]
    warnings.extend(f"专项年限原文：{quote}" for quote in quotes)
    if years is None:
        warnings.append("未从简历确认唯一的总研发年限，草稿暂不填写。")
    return replace(
        output,
        years_of_experience=years,
        headline="职业背景草稿" if headline_has_duration else output.headline,
        evidence=tuple(
            replace(item, summary=(
                "专项年限请核对原文，尚未确认。"
                if _specialty_duration_quotes(item.evidence_span) else item.evidence_span
            )) if has_duration else item
            for item, has_duration in zip(output.evidence, evidence_has_duration, strict=True)
        ),
        warnings=output.warnings + tuple(warnings),
    )


def _validate_profile_output(
    resume_text: str, output: ProfileExtractionOutput, *, allow_partial: bool,
) -> tuple[ProfileExtractionOutput, int, int]:
    if not output.headline.strip():
        raise InvalidProfileExtractorOutputError("headline must not be empty")
    if output.years_of_experience is not None and output.years_of_experience < 0:
        raise InvalidProfileExtractorOutputError("yearsOfExperience must be non-negative")
    if not output.evidence:
        raise InvalidProfileExtractorOutputError("at least one Evidence item is required")
    if not output.skills:
        raise InvalidProfileExtractorOutputError("at least one Skill is required")

    evidence_keys: set[str] = set()
    dropped: set[str] = set()
    aligned_evidence: list[ProposedEvidence] = []
    for evidence in output.evidence:
        key = evidence.key.strip()
        if not key:
            raise InvalidProfileExtractorOutputError("Evidence key must not be empty")
        if key in evidence_keys:
            raise InvalidProfileExtractorOutputError(f"duplicate Evidence key: {key}")
        evidence_keys.add(key)
        if not evidence.summary.strip():
            raise InvalidProfileExtractorOutputError(f"Evidence {key} summary must not be empty")
        if not evidence.source.strip():
            raise InvalidProfileExtractorOutputError(f"Evidence {key} source must not be empty")
        span = evidence.evidence_span
        if not span.strip():
            raise InvalidProfileExtractorOutputError(f"Evidence {key} evidenceSpan must not be empty")
        aligned_span = _align_exact_source_span(resume_text, span)
        if aligned_span is None:
            if allow_partial:
                dropped.add(key)
                continue
            raise InvalidProfileExtractorOutputError(f"Evidence {key} evidenceSpan does not occur in resume text")
        aligned_evidence.append(replace(evidence, evidence_span=aligned_span))

    skill_names: set[str] = set()
    kept_skills = []
    for skill in output.skills:
        normalized_name = skill.name.strip().casefold()
        if not normalized_name:
            raise InvalidProfileExtractorOutputError("Skill name must not be empty")
        if normalized_name in skill_names:
            raise InvalidProfileExtractorOutputError(f"duplicate Skill name: {skill.name.strip()}")
        skill_names.add(normalized_name)
        if not skill.evidence_keys:
            raise InvalidProfileExtractorOutputError(f"Skill {skill.name.strip()} must reference Evidence")
        unknown = [key for key in skill.evidence_keys if key not in evidence_keys]
        if unknown:
            raise InvalidProfileExtractorOutputError(
                f"Skill {skill.name.strip()} references unknown Evidence: {unknown[0]}"
            )
        if dropped.isdisjoint(skill.evidence_keys):
            kept_skills.append(skill)

    if not aligned_evidence:
        raise InvalidProfileExtractorOutputError("no evidenceSpan was grounded in resume text")
    if dropped:
        # In a partial draft show exact excerpts, not summaries that may blend facts
        # from discarded claims. The user still confirms the profile separately.
        aligned_evidence = [replace(item, summary=item.evidence_span) for item in aligned_evidence]
    return (
        replace(output, evidence=tuple(aligned_evidence), skills=tuple(kept_skills)),
        len(dropped), len(output.skills) - len(kept_skills),
    )


def _align_exact_source_span(resume_text: str, model_span: str) -> str | None:
    """Recover an exact source substring only for unique presentation-only differences.

    The model is still not allowed to paraphrase evidence. This helper ignores only
    whitespace and inline Markdown emphasis/code markers, then requires exactly one
    matching location in the source before returning the original contiguous slice.
    """

    if model_span in resume_text:
        return model_span

    target, _ = _format_projection(model_span)
    if len(target) < _MIN_FORMAT_ALIGNMENT_CHARS:
        return None
    source, source_indexes = _format_projection(resume_text)
    if not target or len(target) > len(source):
        return None

    positions: list[int] = []
    start = 0
    while True:
        position = source.find(target, start)
        if position < 0:
            break
        positions.append(position)
        if len(positions) > 1:
            return None
        start = position + 1
    if len(positions) != 1:
        return None

    position = positions[0]
    source_start = source_indexes[position]
    source_end = source_indexes[position + len(target) - 1] + 1
    while (
        source_start > 0
        and resume_text[source_start - 1] in _INLINE_MARKDOWN_FORMATTING
    ):
        source_start -= 1
    while (
        source_end < len(resume_text)
        and resume_text[source_end] in _INLINE_MARKDOWN_FORMATTING
    ):
        source_end += 1

    candidate = resume_text[source_start:source_end]
    candidate_projection, _ = _format_projection(candidate)
    return candidate if candidate_projection == target else None


def _format_projection(value: str) -> tuple[str, tuple[int, ...]]:
    projected: list[str] = []
    indexes: list[int] = []
    for index, character in enumerate(value):
        if character.isspace() or character in _INLINE_MARKDOWN_FORMATTING:
            continue
        projected.append(character)
        indexes.append(index)
    return "".join(projected), tuple(indexes)
