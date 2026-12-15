"""Shared need-for-model rule, not authorization and not an actual call counter."""
from collections.abc import Sequence
from app.application.eligibility import RequirementFitStatus
from app.application.eligibility.models import RequirementEligibilityResult
from app.application.evidence_retrieval.models import CandidateEvidence, EvidenceRelevanceTier
from app.application.semantic_match.models import SemanticRequirementInput, SemanticCandidateInput


def needs_semantic_model(status: RequirementFitStatus, candidates: Sequence[CandidateEvidence]) -> bool:
    return status is not RequirementFitStatus.MATCHED and bool(candidates)


def semantic_requirement_input(
    item: RequirementEligibilityResult, candidates: Sequence[CandidateEvidence],
) -> SemanticRequirementInput:
    """The same bounded input is previewed, size-checked and sent by the workflow."""
    return SemanticRequirementInput(
        requirement_id=item.requirement_id, requirement_index=item.requirement_index,
        type=item.type, importance=item.importance, original_text=item.original_text,
        normalized_capability=item.normalized_capability,
        candidates=tuple(SemanticCandidateInput(
            evidence_id=c.evidence_id, evidence_type=c.evidence_type, summary=c.summary,
            relevance_tier=c.relevance_tier, retrieval_basis=c.retrieval_basis) for c in candidates))


def semantic_input_payload(requirements: tuple[SemanticRequirementInput, ...]) -> dict[str, object]:
    # Long personal shortlists recur across many requirements. Send each summary
    # once, while keeping citation permission and relevance per requirement.
    shared = any(len(item.candidates) > 3 for item in requirements)
    evidence: dict[str, dict[str, str]] = {}

    def references(item: SemanticRequirementInput):
        if not shared:
            return {"candidates": [
                {"evidenceId": c.evidence_id, "summary": c.summary, "evidenceType": c.evidence_type.value,
                 "relevanceTier": c.relevance_tier.value, "retrievalBasis": c.retrieval_basis.value}
                for c in item.candidates
            ]}
        # Keep each row's exact citation scope beside the requirement, rather
        # than repeating dozens of long candidate records for the model to count.
        direct, related = [], []
        for c in item.candidates:
            evidence[c.evidence_id] = {"summary": c.summary, "evidenceType": c.evidence_type.value}
            (direct if c.relevance_tier == EvidenceRelevanceTier.DIRECT else related).append(c.evidence_id)
        return {"directIds": direct, "relatedIds": related}

    rows = [
        {
            "requirementId": item.requirement_id,
            "type": item.type.value,
            "importance": item.importance.value,
            "originalText": item.original_text,
            "normalizedCapability": item.normalized_capability,
            **references(item),
        } for item in requirements
    ]
    return {**({"evidence": evidence} if shared else {}), "requirements": rows}
