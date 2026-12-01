"""Job Requirement workflow: provider output → deterministic gates → Trace."""
from __future__ import annotations

from collections.abc import Callable
from hashlib import sha256
from time import perf_counter
from uuid import uuid4

from app.application.job_requirements import (
    InvalidRequirementExtractorOutputError,
    JobDescriptionNotExtractableError,
    JobRequirementExtractionOutput,
    JobRequirementExtractionProposal,
    RequirementExtractorFailedError,
    RequirementExtractorUnavailableError,
)
from app.application.job_requirements.description_readiness import (
    MAX_DESCRIPTION_CHARS,
    MIN_DESCRIPTION_CHARS,
    description_length_blocker,
)
from app.application.job_requirements.personal_optional_skill import (
    POLICY as PERSONAL_OPTIONAL_SKILL_POLICY,
    preserve_explicit_optional_skill,
)
from app.application.job_requirements.personal_qualifications import (
    POLICY as PERSONAL_QUALIFICATIONS_POLICY,
    preserve_grounded_qualifications,
)
from app.application.job_requirements.personal_skill_proof import POLICY as PERSONAL_SKILL_POLICY, preserve_skill_requiring_proof
from app.application.job_requirements.validation import (
    COVERAGE_POLICY_VERSION,
    GROUNDING_POLICY_VERSION,
    SEMANTIC_POLICY_VERSION,
    GroundingRepairEvent,
    JobRequirementCoverageAudit,
    SemanticRepairEvent,
    audit_job_requirement_coverage,
    repair_job_requirement_grounding,
    repair_job_requirement_semantics,
    validate_explicit_bonus_section_coverage,
    validate_job_requirement_coverage,
    validate_job_requirement_output,
)
from app.application.ports.job_requirement_extractor import (
    AbstractJobRequirementExtractor,
)
from app.application.ports.trace_unit_of_work import AbstractTraceUnitOfWork
from app.application.tracing import TraceWrite

TraceUnitOfWorkFactory = Callable[[], AbstractTraceUnitOfWork]

EXTRACTOR_VERSION = "requirement-extractor-v42.96"
PROMPT_VERSION = "requirement-extraction-v10"
PERSONAL_EXTRACTOR_VERSION = f"{EXTRACTOR_VERSION}+{PERSONAL_SKILL_POLICY}+{PERSONAL_OPTIONAL_SKILL_POLICY}+{PERSONAL_QUALIFICATIONS_POLICY}"


class ExtractJobRequirementsWorkflow:
    """Produce grounded Requirement facts without reading or writing ORM models."""

    def __init__(
        self,
        extractor: AbstractJobRequirementExtractor,
        trace_uow_factory: TraceUnitOfWorkFactory,
        *, personal_skill_proof: bool = False,
    ) -> None:
        self._extractor = extractor
        self._trace_uow_factory = trace_uow_factory
        self._personal_skill_proof = personal_skill_proof
        self._extractor_version = PERSONAL_EXTRACTOR_VERSION if personal_skill_proof else EXTRACTOR_VERSION

    @property
    def max_provider_calls_per_execution(self) -> int:
        return self._extractor.max_provider_calls_per_execution

    def execute(self, *, job_id: str, description: str) -> JobRequirementExtractionProposal:
        normalized = description.strip()
        blocker = description_length_blocker(normalized)
        if blocker == "description_incomplete":
            raise JobDescriptionNotExtractableError(
                f"Job description must contain at least {MIN_DESCRIPTION_CHARS} characters"
            )
        if blocker == "description_too_long":
            raise JobDescriptionNotExtractableError(
                f"Job description must contain at most {MAX_DESCRIPTION_CHARS} characters"
            )

        run_id = f"run_{uuid4().hex}"
        started = perf_counter()
        model = self._extractor.model_name
        output: JobRequirementExtractionOutput | None = None
        grounding_repairs: tuple[GroundingRepairEvent, ...] = ()
        semantic_repairs: tuple[SemanticRepairEvent, ...] = ()
        coverage_audit: JobRequirementCoverageAudit | None = None
        input_tokens: int | None = None
        output_tokens: int | None = None
        provider_calls = 0
        personal_repairs = ()
        personal_optional_repairs = ()
        personal_qualification_repairs = ()

        try:
            result = self._extractor.extract(normalized)
            model = result.model
            input_tokens = result.input_tokens
            output_tokens = result.output_tokens
            provider_calls = result.provider_calls
            grounding_result = repair_job_requirement_grounding(normalized, result.output)
            grounding_repairs = grounding_result.repairs
            semantic_result = repair_job_requirement_semantics(
                normalized,
                grounding_result.output,
            )
            output = semantic_result.output
            semantic_repairs = semantic_result.repairs
            if self._personal_skill_proof:
                output, personal_repairs = preserve_skill_requiring_proof(normalized, output)
                output, personal_optional_repairs = preserve_explicit_optional_skill(normalized, output)
                output, personal_qualification_repairs = preserve_grounded_qualifications(normalized, output)
            validate_job_requirement_output(normalized, output)
            coverage_audit = audit_job_requirement_coverage(normalized, output)
            validate_job_requirement_coverage(coverage_audit)
            validate_explicit_bonus_section_coverage(normalized, output)
        except (
            RequirementExtractorUnavailableError,
            RequirementExtractorFailedError,
            InvalidRequirementExtractorOutputError,
        ) as error:
            error.run_id = run_id
            reported_provider_calls = getattr(error, "provider_calls", 0)
            if reported_provider_calls:
                provider_calls = reported_provider_calls
            error.provider_calls = provider_calls
            if isinstance(error, RequirementExtractorFailedError):
                if error.input_tokens is not None:
                    input_tokens = error.input_tokens
                if error.output_tokens is not None:
                    output_tokens = error.output_tokens
            self._record_trace(
                run_id=run_id,
                job_id=job_id,
                description=normalized,
                model=model,
                output=output,
                grounding_repairs=grounding_repairs,
                semantic_repairs=semantic_repairs,
                personal_repairs=personal_repairs,
                personal_optional_repairs=personal_optional_repairs,
                personal_qualification_repairs=personal_qualification_repairs,
                coverage_audit=coverage_audit,
                latency_ms=self._elapsed_ms(started),
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                provider_calls=provider_calls,
                error=str(error),
            )
            raise
        except Exception as error:
            wrapped = RequirementExtractorFailedError(
                "Requirement extractor failed before producing usable output",
                run_id=run_id,
            )
            self._record_trace(
                run_id=run_id,
                job_id=job_id,
                description=normalized,
                model=model,
                output=output,
                grounding_repairs=grounding_repairs,
                semantic_repairs=semantic_repairs,
                personal_repairs=personal_repairs,
                personal_optional_repairs=personal_optional_repairs,
                personal_qualification_repairs=personal_qualification_repairs,
                coverage_audit=coverage_audit,
                latency_ms=self._elapsed_ms(started),
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                provider_calls=provider_calls,
                error=f"{type(error).__name__}: unexpected extractor error",
            )
            raise wrapped from error

        assert output is not None
        self._record_trace(
            run_id=run_id,
            job_id=job_id,
            description=normalized,
            model=model,
            output=output,
            grounding_repairs=grounding_repairs,
            semantic_repairs=semantic_repairs,
            personal_repairs=personal_repairs,
            personal_optional_repairs=personal_optional_repairs,
            personal_qualification_repairs=personal_qualification_repairs,
            coverage_audit=coverage_audit,
            latency_ms=self._elapsed_ms(started),
            input_tokens=input_tokens,
            output_tokens=output_tokens,
            provider_calls=provider_calls,
            error=None,
        )
        return JobRequirementExtractionProposal(
            trace_run_id=run_id,
            extractor_version=self._extractor_version,
            model=model,
            prompt_version=PROMPT_VERSION,
            requirements=output.requirements,
            provider_calls=provider_calls,
        )

    def _record_trace(
        self,
        *,
        run_id: str,
        job_id: str,
        description: str,
        model: str,
        output: JobRequirementExtractionOutput | None,
        grounding_repairs: tuple[GroundingRepairEvent, ...],
        semantic_repairs: tuple[SemanticRepairEvent, ...],
        personal_repairs: tuple[int, ...],
        personal_optional_repairs: tuple[int, ...],
        personal_qualification_repairs: tuple[tuple[int, str], ...],
        coverage_audit: JobRequirementCoverageAudit | None,
        latency_ms: int,
        input_tokens: int | None,
        output_tokens: int | None,
        provider_calls: int,
        error: str | None,
    ) -> None:
        with self._trace_uow_factory() as uow:
            uow.traces.add(
                TraceWrite(
                    run_id=run_id,
                    capability="requirement_extraction",
                    version=self._extractor_version,
                    model=model,
                    prompt_version=PROMPT_VERSION,
                    input_refs={
                        "jobId": job_id,
                        "descriptionSha256": sha256(
                            description.encode("utf-8")
                        ).hexdigest(),
                        "characterCount": len(description),
                        "providerCalls": provider_calls,
                    },
                    output=(
                        {
                            **_requirement_output_dict(output, grounding_repairs, semantic_repairs, coverage_audit),
                            **({
                                "personalSkillProofRepairs": list(personal_repairs),
                                "personalOptionalSkillRepairs": list(personal_optional_repairs),
                                "personalQualificationRepairs": [
                                    {"requirementIndex": index, "strategy": strategy}
                                    for index, strategy in personal_qualification_repairs
                                ],
                            } if self._personal_skill_proof else {}),
                        }
                        if output is not None
                        else None
                    ),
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


def _requirement_output_dict(
    output: JobRequirementExtractionOutput,
    grounding_repairs: tuple[GroundingRepairEvent, ...],
    semantic_repairs: tuple[SemanticRepairEvent, ...],
    coverage_audit: JobRequirementCoverageAudit | None,
) -> dict:
    return {
        "groundingPolicyVersion": GROUNDING_POLICY_VERSION,
        "groundingRepairs": [
            {
                "requirementIndex": item.requirement_index,
                "field": item.field,
                "strategy": item.strategy.value,
            }
            for item in grounding_repairs
        ],
        "semanticPolicyVersion": SEMANTIC_POLICY_VERSION,
        "semanticRepairs": [
            {
                "requirementIndex": item.requirement_index,
                "strategy": item.strategy.value,
            }
            for item in semantic_repairs
        ],
        "coveragePolicyVersion": COVERAGE_POLICY_VERSION,
        "coverageAudit": (
            {
                "dutyCandidateCount": coverage_audit.duty_candidate_count,
                "coveredDutyCount": coverage_audit.covered_duty_count,
                "minimumCoveredDutyCount": coverage_audit.minimum_covered_duty_count,
                "enforced": coverage_audit.enforced,
            }
            if coverage_audit is not None
            else None
        ),
        "requirements": [
            {
                "type": item.type.value,
                "originalText": item.original_text,
                "normalizedCapability": item.normalized_capability,
                "importance": item.importance.value,
                "evidenceSpan": item.evidence_span,
                "confidence": item.confidence,
            }
            for item in output.requirements
        ]
    }
