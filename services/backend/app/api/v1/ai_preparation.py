"""Read the latest review and explicitly request a grounded preparation draft."""
import json
from fastapi import APIRouter, Depends

from app.api import deps
from app.application.job_queries.errors import JobNotFoundError
from app.application.job_requirements.call_models import RequirementCallConflict, digest
from app.byok.api import CallInput, state
from app.byok.calls import execution
from app.demo.sessions import DemoError
from app.llm.preparation import generate
from app.repositories.sqlalchemy_preparation_call import PreparationCalls

router = APIRouter(prefix="/jobs/{job_id}")


def review_inputs(job_id: str, history=Depends(deps.get_match_report_history_use_case),
                  release=Depends(deps.get_mvp_job_requirement_release_readiness_use_case)):
    job = deps.get_job_query_repository().get_job(job_id)
    if not job:
        raise JobNotFoundError("Job not found")
    journal = PreparationCalls(deps.session_factory())
    check = release.inspect_facts(job_id)
    extraction = deps.get_job_requirement_query_repository().get_latest(job_id)
    review = match = plan = snapshot = None
    facts = []
    confirmed = False
    materials = journal.history(job_id)
    if (not job.user_marked_inactive and check.release_eligible and extraction and
            check.extraction_id == extraction.extraction_id and extraction.provider == "openai"):
        review = dict(extractionId=check.extraction_id, inputHash=check.extraction_input_hash,
                      factsDigest=check.requirement_facts_digest,
                      requirements=[r.original_text for r in extraction.requirements])
        confirmed = bool(extraction.user_confirmation_id)
    entries = history.execute(job_id) if confirmed else ()
    if entries and not entries[0].stale_reasons and entries[0].stored.report.provider_calls:
        stored = entries[0].stored
        report = stored.report
        profile = deps.get_career_context_query_repository().get_current_profile()
        if not profile or profile.id != report.profile_id:
            raise DemoError("stale_profile", 409, "资料已变动，请刷新后核对。")
        evidence = {e.id: e.summary for e in profile.evidence}
        items = []
        for item in report.requirement_results:
            linked = {k: evidence[k] for k in item.evidence_ids if k in evidence}
            facts.append(dict(requirementId=item.requirement_id, text=item.original_text,
                              verdict=item.semantic_verdict.value, evidence=linked))
            items.append({**facts[-1], "evidence": list(linked.values()), "evidenceIds": list(linked),
                          "reason": item.reason, "ruleStatus": item.eligibility_status.value,
                          "importance": item.importance.value})
        match = dict(reportId=stored.id, model=report.model, recommendation=report.recommendation.value, items=items,
                     preferences=[dict(status=p.status.value, reason=p.reason) for p in report.preference_checks])
        connection = state().connection
        if connection and not any(m["reportId"] == stored.id for m in materials):
            snapshot = dict(jobId=job_id, reportId=stored.id, profileId=report.profile_id,
                searchIntentId=report.search_intent_id, previousExtractionId=report.extraction_id,
                inputHash=extraction.input_hash, availabilityRevision=job.availability_revision,
                version="preparation-v3", factsDigest=digest(facts), connectionVersion=state().version,
                model=connection.model, maxOutputTokens=4096, timeoutSeconds=60)
            plan = dict(planDigest=digest(snapshot), model=connection.model, maxProviderCalls=1,
                        maxOutputTokens=4096, requirements=[i["text"] for i in items],
                        evidence=list(dict.fromkeys(s for i in items for s in i["evidence"])))
    return (dict(jobId=job_id, title=job.title, description=job.description or "", confirmed=confirmed,
                 review=review, match=match, materials=materials, latestRequest=journal.get(job_id),
                 preparationPlan=plan), snapshot, facts, journal)


@router.get("/review")
def review(data=Depends(review_inputs)):
    return data[0]


@router.get("/preparation-calls/{action_id}")
def receipt(job_id: str, action_id: str):
    result = PreparationCalls(deps.session_factory()).get(job_id, action_id)
    if not result:
        raise DemoError("call_not_found", 404, "未找到原请求，请核对后再操作。")
    return result


@router.post("/preparation-calls")
def prepare(job_id: str, command: CallInput, data=Depends(review_inputs)):
    _, snapshot, facts, journal = data
    session = state()
    with execution(session):
        if not command.confirmed or command.maxProviderCalls != 1:
            raise DemoError("consent_required", 409, "请确认本次调用范围和费用。")
        if not journal.get(job_id, command.actionId):
            if (not snapshot or snapshot["connectionVersion"] != session.version or
                    command.planDigest != digest(snapshot)):
                raise DemoError("stale_plan", 409, "准备依据已变化或已保存，请刷新查看。")
            if len(json.dumps(facts, ensure_ascii=False)) > 30000:
                raise DemoError("input_limit", 422, "可引用的资料过长，请精简后再试。")
        try:
            record, claimed = journal.reserve(job_id=job_id, action_id=command.actionId,
                command=command.model_dump(), snapshot=snapshot, acknowledged=command.acknowledgedPriorRequestId)
        except RequirementCallConflict as exc:
            raise DemoError(str(exc), 409, "请核对资料、上次请求和已保存材料。") from None
        if not claimed:
            return record
        try:
            result = generate(session, journal, command.actionId, facts)
            journal.complete(command.actionId, result)
        except Exception as exc:
            journal.fail(command.actionId, "facts_changed" if isinstance(exc, RequirementCallConflict)
                         else "preparation_invalid")
        return journal.get(job_id, command.actionId)
