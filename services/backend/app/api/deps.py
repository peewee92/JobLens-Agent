"""FastAPI dependency providers (Dependency Injection)."""
from collections.abc import Callable, Mapping
from contextlib import contextmanager
from pathlib import Path

from fastapi import Depends
from sqlalchemy import inspect

from app.agent.context import CareerAgentContextBuilder
from app.agent.entrypoint import CareerAgentEntrypoint
from app.repositories.sqlalchemy_career_agent_checkpoint import SqlAlchemyCareerAgentCheckpointStore
from app.agent.graph.hitl_service import CareerAgentHitlService
from app.agent.runtimes import CareerAgentRuntime, WorkflowCareerAgentRuntime
from app.agent.tool_registry import CareerAgentToolRegistry

from app.application.application_workspace.status_use_case import UpdateApplicationStatusUseCase
from app.application.application_workspace.execution_action import CreateStudyExecutionActionsUseCase, UpdateExecutionActionStatusUseCase
from app.application.application_workspace.evidence_proposal import ConfirmEvidenceProposalUseCase, CreateEvidenceProposalUseCase
from app.application.application_workspace.interview_mock import (
    BuildInterviewMockQuestionSetUseCase,
    ReviewInterviewMockAnswerUseCase,
)
from app.application.application_workspace.resume_variant import BuildResumeVariantProposalUseCase, ReviewResumeVariantUseCase, SaveResumeVariantUseCase
from app.application.application_workspace.use_case import CreateApplicationWorkspaceUseCase
from app.application.career_context.release import (
    GetCareerContextReleaseReadinessUseCase,
)
from app.application.career_context.use_cases import (
    GetProfileUseCase,
    GetSearchIntentUseCase,
    SaveProfileUseCase,
    SaveSearchIntentUseCase,
)
from app.application.create_target_cohort import (
    CreateFeedbackTargetCohortUseCase,
    CreateManualTargetCohortUseCase,
    CreateTargetCohortUseCase,
)
from app.application.eligibility import EvaluateJobEligibilityUseCase
from app.application.evidence_retrieval import RetrieveJobEvidenceUseCase
from app.application.job_import_queries.use_cases import GetJobImportDetailUseCase
from app.application.job_preparation.bundle import BuildJobPreparationBundleUseCase
from app.application.job_preparation.readiness import GetJobPreparationReadinessUseCase
from app.application.job_imports import ImportJobsUseCase
from app.application.job_queries.use_cases import GetJobUseCase, ListJobsUseCase
from app.application.job_requirements.release import (
    GetJobRequirementReleaseReadinessUseCase,
)
from app.application.job_requirements.use_cases import (
    ExtractJobRequirementsUseCase,
    GetJobRequirementExtractionUseCase,
    GetLatestJobRequirementsUseCase,
)
from app.application.match_batch_execution import ExecuteBatchMatchUseCase
from app.application.match_batch_planning import PlanBatchMatchUseCase
from app.application.match_blocker_summary import BuildMatchBlockerSummaryUseCase
from app.application.match_improvement import GetMatchImprovementUseCase
from app.application.match_inputs.readiness import GetMatchInputReadinessUseCase
from app.application.match_ranking import BatchRankMatchReportsUseCase
from app.application.match_report import BuildJobMatchReportUseCase
from app.application.match_review import GetMatchReviewReadinessUseCase
from app.application.recommendation_coverage import BuildRecommendationCoverageUseCase
from app.application.requirement_batch_execution import ExecuteRequirementBatchUseCase
from app.application.semantic_match.use_case import RunJobSemanticMatchUseCase
from app.application.target_cohort_candidates import ListTargetCohortCandidatesUseCase
from app.application.target_cohort_gap_query import (
    BuildSelectedFeedbackTargetCohortGapDetailsUseCase,
)
from app.application.target_cohort_requirement_aggregation import (
    AggregateTargetCohortRequirementsUseCase,
)
from app.application.user_feedback import (
    CreateUserFeedbackUseCase,
    ListLatestUserFeedbackUseCase,
    ListUserFeedbackUseCase,
)
from app.application.user_feedback_eval import UserFeedbackMatchEvalQueryUseCase
from app.application.user_feedback_target_cohort import (
    UserFeedbackTargetCohortSourceUseCase,
)
from app.application.profile_evals.use_cases import (
    GetAcceptedProfileEvalBaselineUseCase,
    GetProfileEvalRunUseCase,
    ListProfileEvalRunsUseCase,
    ReviewProfileEvalRunUseCase,
)
from app.application.requirement_acceptance.readiness_dashboard import (
    GetRequirementAcceptanceReadinessDashboardUseCase,
)
from app.application.requirement_acceptance.run_use_cases import (
    GetRequirementAcceptanceRunUseCase,
    ListRequirementAcceptanceRunsUseCase,
    ReviewRequirementAcceptanceCanaryUseCase,
)
from app.application.requirement_evals.use_cases import (
    GetAcceptedRequirementEvalBaselineUseCase,
    GetRequirementEvalRunUseCase,
    ListRequirementEvalRunsUseCase,
    ReviewRequirementEvalRunUseCase,
)
from app.application.requirement_reviews.use_cases import (
    CreateRequirementReviewBatchUseCase,
    FinalizeRequirementReviewBatchUseCase,
    GetAcceptedRequirementReviewBaselineUseCase,
    GetRequirementReviewBatchUseCase,
    ListRequirementReviewBatchesUseCase,
    ListRequirementReviewCandidatesUseCase,
    ReviewRequirementBatchCaseUseCase,
)
from app.application.ports.job_requirement_release_repository import (
    AbstractJobRequirementReleaseQueryRepository,
)
from app.application.ports.semantic_matcher import AbstractSemanticMatcher
from app.application.ports import (
    AbstractCareerContextQueryRepository,
    AbstractCareerContextUnitOfWork,
    AbstractJobImportQueryRepository,
    AbstractJobQueryRepository,
    AbstractJobRequirementExtractor,
    AbstractJobRequirementQueryRepository,
    AbstractJobRequirementUnitOfWork,
    AbstractMatchReportQueryRepository,
    AbstractProfileEvalQueryRepository,
    AbstractProfileEvalReviewUnitOfWork,
    AbstractProfileExtractor,
    AbstractRequirementAcceptanceRunQueryRepository,
    AbstractRequirementAcceptanceRunUnitOfWork,
    AbstractRequirementEvalQueryRepository,
    AbstractRequirementEvalReviewUnitOfWork,
    AbstractRequirementReviewQueryRepository,
    AbstractRequirementReviewUnitOfWork,
    AbstractResumeDocumentParser,
    AbstractTraceUnitOfWork,
    AbstractUnitOfWork,
)
from app.core.config import get_settings
from app.db.models.common import (
    new_application_timeline_event_id,
    new_application_workspace_id,
    new_execution_action_id,
    new_evidence_proposal_id,
    new_resume_variant_id,
    utc_now,
)
from app.db.session import SessionLocal, engine
from app.document_parsers import ResumeDocumentParser
from app.llm import (
    build_job_requirement_extractor,
    build_profile_extractor,
    build_semantic_matcher,
)
from app.repositories.sqlalchemy_application_workspace_repository import (
    SqlAlchemyApplicationTimelineRepository,
    SqlAlchemyApplicationWorkspaceRepository,
    SqlAlchemyExecutionActionRepository,
    SqlAlchemyEvidenceProposalRepository,
    SqlAlchemyResumeVariantRepository,
)
from app.repositories.sqlalchemy_job_requirement_release_repository import (
    SqlAlchemyJobRequirementReleaseQueryRepository,
)
from app.repositories import (
    SqlAlchemyCareerContextQueryRepository,
    SqlAlchemyCareerContextUnitOfWork,
    SqlAlchemyJobImportQueryRepository,
    SqlAlchemyJobQueryRepository,
    SqlAlchemyJobRequirementQueryRepository,
    SqlAlchemyJobRequirementUnitOfWork,
    SqlAlchemyMatchReportQueryRepository,
    SqlAlchemyMatchReportUnitOfWork,
    SqlAlchemyProfileEvalQueryRepository,
    SqlAlchemyProfileEvalReviewUnitOfWork,
    SqlAlchemyRequirementAcceptanceRunQueryRepository,
    SqlAlchemyRequirementAcceptanceRunUnitOfWork,
    SqlAlchemyRequirementEvalQueryRepository,
    SqlAlchemyRequirementEvalReviewUnitOfWork,
    SqlAlchemyRequirementReviewQueryRepository,
    SqlAlchemyRequirementReviewUnitOfWork,
    SqlAlchemyTraceUnitOfWork,
    SqlAlchemyUnitOfWork,
)
from app.repositories.sqlalchemy_trace_repository import SqlAlchemyTraceRepository
from app.repositories.sqlalchemy_user_feedback_repository import (
    SqlAlchemyUserFeedbackQueryRepository,
)
from app.repositories.sqlalchemy_user_feedback_schema import (
    inspect_user_feedback_persistence_readiness,
)
from app.repositories.sqlalchemy_user_feedback_unit_of_work import (
    SqlAlchemyUserFeedbackUnitOfWork,
)
from app.workflows import (
    ExtractJobRequirementsWorkflow,
    ProposeProfileFromDocumentWorkflow,
    ProposeProfileFromResumeWorkflow,
    SemanticMatchWorkflow,
)
from app.workflows.job_requirement_extraction import EXTRACTOR_VERSION, PROMPT_VERSION

from app.db.context import current_database


def session_factory():
    context = current_database.get()
    return context.sessions if context is not None else SessionLocal


def database_engine():
    context = current_database.get()
    return context.engine if context is not None else engine


UnitOfWorkFactory = Callable[[], AbstractUnitOfWork]
CareerContextUnitOfWorkFactory = Callable[[], AbstractCareerContextUnitOfWork]
TraceUnitOfWorkFactory = Callable[[], AbstractTraceUnitOfWork]
ProfileEvalReviewUnitOfWorkFactory = Callable[[], AbstractProfileEvalReviewUnitOfWork]
RequirementEvalReviewUnitOfWorkFactory = Callable[
    [], AbstractRequirementEvalReviewUnitOfWork
]
RequirementReviewUnitOfWorkFactory = Callable[
    [], AbstractRequirementReviewUnitOfWork
]
JobRequirementUnitOfWorkFactory = Callable[[], AbstractJobRequirementUnitOfWork]
RequirementAcceptanceRunUnitOfWorkFactory = Callable[
    [], AbstractRequirementAcceptanceRunUnitOfWork
]


def get_uow_factory() -> UnitOfWorkFactory:
    """Provide a factory; the application use case opens the transaction scope.

    FastAPI owns dependency construction, but the use case owns the exact
    commit/rollback boundary through ``with uow_factory() as uow``.
    """

    return lambda: SqlAlchemyUnitOfWork(session_factory())


def get_career_context_uow_factory() -> CareerContextUnitOfWorkFactory:
    return lambda: SqlAlchemyCareerContextUnitOfWork(session_factory())


def get_trace_uow_factory() -> TraceUnitOfWorkFactory:
    return lambda: SqlAlchemyTraceUnitOfWork(session_factory())


def get_profile_extractor() -> AbstractProfileExtractor:
    configured = get_settings()
    if configured.profile_extractor_provider.strip().casefold() == "openai":
        from app.llm.profile_extractors import AuthorizationRequiredProfileExtractor
        return AuthorizationRequiredProfileExtractor()
    return build_profile_extractor(configured)


def get_profile_extraction_workflow(
    extractor: AbstractProfileExtractor = Depends(get_profile_extractor),
    trace_uow_factory: TraceUnitOfWorkFactory = Depends(get_trace_uow_factory),
) -> ProposeProfileFromResumeWorkflow:
    return ProposeProfileFromResumeWorkflow(extractor, trace_uow_factory)


def get_resume_document_parser() -> AbstractResumeDocumentParser:
    return ResumeDocumentParser()


def get_profile_document_workflow(
    parser: AbstractResumeDocumentParser = Depends(get_resume_document_parser),
    profile_workflow: ProposeProfileFromResumeWorkflow = Depends(
        get_profile_extraction_workflow
    ),
) -> ProposeProfileFromDocumentWorkflow:
    return ProposeProfileFromDocumentWorkflow(parser, profile_workflow)


def get_job_requirement_extractor() -> AbstractJobRequirementExtractor:
    configured = get_settings()
    providers = (configured.requirement_extractor_provider, configured.requirement_extractor_fallback_provider)
    if any(provider.strip().casefold() == "openai" for provider in providers):
        from app.llm.job_requirement_extractors import AuthorizationRequiredRequirementExtractor
        return AuthorizationRequiredRequirementExtractor()
    return build_job_requirement_extractor(configured)


def get_job_requirement_workflow(
    extractor: AbstractJobRequirementExtractor = Depends(
        get_job_requirement_extractor
    ),
    trace_uow_factory: TraceUnitOfWorkFactory = Depends(get_trace_uow_factory),
) -> ExtractJobRequirementsWorkflow:
    return ExtractJobRequirementsWorkflow(extractor, trace_uow_factory)


def get_semantic_matcher() -> AbstractSemanticMatcher:
    # The legacy HTTP paths have no per-request authorization or cost journal.
    # Never let a pre-existing live provider configuration bypass the zero-budget
    # main-flow boundary. Fixture and disabled adapters remain available offline.
    from app.byok.context import model_settings
    configured = model_settings(get_settings())
    if configured.semantic_match_provider.strip().casefold() == "openai":
        from app.llm.semantic_matchers import AuthorizationRequiredSemanticMatcher
        return AuthorizationRequiredSemanticMatcher()
    return build_semantic_matcher(configured)


def get_semantic_match_workflow(
    matcher: AbstractSemanticMatcher = Depends(get_semantic_matcher),
    trace_uow_factory: TraceUnitOfWorkFactory = Depends(get_trace_uow_factory),
) -> SemanticMatchWorkflow:
    return SemanticMatchWorkflow(
        matcher=matcher,
        trace_uow_factory=trace_uow_factory,
    )


def get_job_requirement_query_repository() -> AbstractJobRequirementQueryRepository:
    return SqlAlchemyJobRequirementQueryRepository(session_factory())


def get_job_requirement_uow_factory() -> JobRequirementUnitOfWorkFactory:
    return lambda: SqlAlchemyJobRequirementUnitOfWork(session_factory())


def get_profile_eval_query_repository() -> AbstractProfileEvalQueryRepository:
    return SqlAlchemyProfileEvalQueryRepository(session_factory())


def get_profile_eval_review_uow_factory() -> ProfileEvalReviewUnitOfWorkFactory:
    return lambda: SqlAlchemyProfileEvalReviewUnitOfWork(session_factory())


def get_list_profile_eval_runs_use_case(
    repository: AbstractProfileEvalQueryRepository = Depends(
        get_profile_eval_query_repository
    ),
) -> ListProfileEvalRunsUseCase:
    return ListProfileEvalRunsUseCase(repository)


def get_get_profile_eval_run_use_case(
    repository: AbstractProfileEvalQueryRepository = Depends(
        get_profile_eval_query_repository
    ),
) -> GetProfileEvalRunUseCase:
    return GetProfileEvalRunUseCase(repository)


def get_review_profile_eval_run_use_case(
    repository: AbstractProfileEvalQueryRepository = Depends(
        get_profile_eval_query_repository
    ),
    uow_factory: ProfileEvalReviewUnitOfWorkFactory = Depends(
        get_profile_eval_review_uow_factory
    ),
) -> ReviewProfileEvalRunUseCase:
    return ReviewProfileEvalRunUseCase(repository, uow_factory)


def get_accepted_profile_eval_baseline_use_case(
    repository: AbstractProfileEvalQueryRepository = Depends(
        get_profile_eval_query_repository
    ),
) -> GetAcceptedProfileEvalBaselineUseCase:
    return GetAcceptedProfileEvalBaselineUseCase(repository)


def get_requirement_eval_query_repository() -> AbstractRequirementEvalQueryRepository:
    return SqlAlchemyRequirementEvalQueryRepository(session_factory())


def get_requirement_eval_review_uow_factory() -> RequirementEvalReviewUnitOfWorkFactory:
    return lambda: SqlAlchemyRequirementEvalReviewUnitOfWork(session_factory())


def get_list_requirement_eval_runs_use_case(
    repository: AbstractRequirementEvalQueryRepository = Depends(
        get_requirement_eval_query_repository
    ),
) -> ListRequirementEvalRunsUseCase:
    return ListRequirementEvalRunsUseCase(repository)


def get_get_requirement_eval_run_use_case(
    repository: AbstractRequirementEvalQueryRepository = Depends(
        get_requirement_eval_query_repository
    ),
) -> GetRequirementEvalRunUseCase:
    return GetRequirementEvalRunUseCase(repository)


def get_review_requirement_eval_run_use_case(
    repository: AbstractRequirementEvalQueryRepository = Depends(
        get_requirement_eval_query_repository
    ),
    uow_factory: RequirementEvalReviewUnitOfWorkFactory = Depends(
        get_requirement_eval_review_uow_factory
    ),
) -> ReviewRequirementEvalRunUseCase:
    return ReviewRequirementEvalRunUseCase(repository, uow_factory)


def get_accepted_requirement_eval_baseline_use_case(
    repository: AbstractRequirementEvalQueryRepository = Depends(
        get_requirement_eval_query_repository
    ),
) -> GetAcceptedRequirementEvalBaselineUseCase:
    return GetAcceptedRequirementEvalBaselineUseCase(repository)


def get_requirement_acceptance_run_query_repository() -> (
    AbstractRequirementAcceptanceRunQueryRepository
):
    return SqlAlchemyRequirementAcceptanceRunQueryRepository(session_factory())


def get_requirement_acceptance_readiness_dashboard_use_case(
    repository: AbstractRequirementAcceptanceRunQueryRepository = Depends(
        get_requirement_acceptance_run_query_repository
    ),
) -> GetRequirementAcceptanceReadinessDashboardUseCase:
    settings = get_settings()
    backend_root = Path(__file__).resolve().parents[2]
    project_root = backend_root.parents[1]
    private_root = (
        Path(settings.requirement_acceptance_private_root).expanduser().resolve()
        if settings.requirement_acceptance_private_root
        else project_root / "data" / "private" / "requirement-acceptance"
    )
    return GetRequirementAcceptanceReadinessDashboardUseCase(
        runs=repository,
        private_root=private_root,
        backend_root=backend_root,
        database_url=settings.database_url,
        provider=settings.requirement_extractor_provider,
        model=settings.requirement_extractor_model,
        api_key_configured=bool(settings.openai_api_key),
        extractor_version=EXTRACTOR_VERSION,
        prompt_version=PROMPT_VERSION,
        web_base_url=settings.web_base_url,
    )


def get_list_requirement_acceptance_runs_use_case(
    repository: AbstractRequirementAcceptanceRunQueryRepository = Depends(
        get_requirement_acceptance_run_query_repository
    ),
) -> ListRequirementAcceptanceRunsUseCase:
    return ListRequirementAcceptanceRunsUseCase(repository)


def get_requirement_acceptance_run_use_case(
    repository: AbstractRequirementAcceptanceRunQueryRepository = Depends(
        get_requirement_acceptance_run_query_repository
    ),
) -> GetRequirementAcceptanceRunUseCase:
    return GetRequirementAcceptanceRunUseCase(repository)


def get_requirement_acceptance_run_uow_factory() -> (
    RequirementAcceptanceRunUnitOfWorkFactory
):
    return lambda: SqlAlchemyRequirementAcceptanceRunUnitOfWork(session_factory())


def get_review_requirement_acceptance_canary_use_case(
    repository: AbstractRequirementAcceptanceRunQueryRepository = Depends(
        get_requirement_acceptance_run_query_repository
    ),
    uow_factory: RequirementAcceptanceRunUnitOfWorkFactory = Depends(
        get_requirement_acceptance_run_uow_factory
    ),
) -> ReviewRequirementAcceptanceCanaryUseCase:
    return ReviewRequirementAcceptanceCanaryUseCase(repository, uow_factory)


def get_requirement_review_query_repository() -> AbstractRequirementReviewQueryRepository:
    return SqlAlchemyRequirementReviewQueryRepository(session_factory())


def get_requirement_review_uow_factory() -> RequirementReviewUnitOfWorkFactory:
    return lambda: SqlAlchemyRequirementReviewUnitOfWork(session_factory())


def get_list_requirement_review_candidates_use_case(
    repository: AbstractRequirementReviewQueryRepository = Depends(
        get_requirement_review_query_repository
    ),
) -> ListRequirementReviewCandidatesUseCase:
    return ListRequirementReviewCandidatesUseCase(repository)


def get_create_requirement_review_batch_use_case(
    repository: AbstractRequirementReviewQueryRepository = Depends(
        get_requirement_review_query_repository
    ),
    uow_factory: RequirementReviewUnitOfWorkFactory = Depends(
        get_requirement_review_uow_factory
    ),
) -> CreateRequirementReviewBatchUseCase:
    return CreateRequirementReviewBatchUseCase(repository, uow_factory)


def get_list_requirement_review_batches_use_case(
    repository: AbstractRequirementReviewQueryRepository = Depends(
        get_requirement_review_query_repository
    ),
) -> ListRequirementReviewBatchesUseCase:
    return ListRequirementReviewBatchesUseCase(repository)


def get_get_requirement_review_batch_use_case(
    repository: AbstractRequirementReviewQueryRepository = Depends(
        get_requirement_review_query_repository
    ),
) -> GetRequirementReviewBatchUseCase:
    return GetRequirementReviewBatchUseCase(repository)


def get_review_requirement_batch_case_use_case(
    repository: AbstractRequirementReviewQueryRepository = Depends(
        get_requirement_review_query_repository
    ),
    uow_factory: RequirementReviewUnitOfWorkFactory = Depends(
        get_requirement_review_uow_factory
    ),
) -> ReviewRequirementBatchCaseUseCase:
    return ReviewRequirementBatchCaseUseCase(repository, uow_factory)


def get_finalize_requirement_review_batch_use_case(
    repository: AbstractRequirementReviewQueryRepository = Depends(
        get_requirement_review_query_repository
    ),
    uow_factory: RequirementReviewUnitOfWorkFactory = Depends(
        get_requirement_review_uow_factory
    ),
) -> FinalizeRequirementReviewBatchUseCase:
    return FinalizeRequirementReviewBatchUseCase(repository, uow_factory)


def get_accepted_requirement_review_baseline_use_case(
    repository: AbstractRequirementReviewQueryRepository = Depends(
        get_requirement_review_query_repository
    ),
) -> GetAcceptedRequirementReviewBaselineUseCase:
    return GetAcceptedRequirementReviewBaselineUseCase(repository)


def get_career_context_query_repository() -> AbstractCareerContextQueryRepository:
    return SqlAlchemyCareerContextQueryRepository(session_factory())


def get_get_profile_use_case(
    repository: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
) -> GetProfileUseCase:
    return GetProfileUseCase(repository)


def get_career_context_release_readiness_use_case(
    repository: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
) -> GetCareerContextReleaseReadinessUseCase:
    return GetCareerContextReleaseReadinessUseCase(repository)


def get_save_profile_use_case(
    uow_factory: CareerContextUnitOfWorkFactory = Depends(
        get_career_context_uow_factory
    ),
) -> SaveProfileUseCase:
    return SaveProfileUseCase(uow_factory)


def get_get_search_intent_use_case(
    repository: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
) -> GetSearchIntentUseCase:
    return GetSearchIntentUseCase(repository)


def get_save_search_intent_use_case(
    uow_factory: CareerContextUnitOfWorkFactory = Depends(
        get_career_context_uow_factory
    ),
) -> SaveSearchIntentUseCase:
    return SaveSearchIntentUseCase(uow_factory)


def get_job_import_query_repository() -> AbstractJobImportQueryRepository:
    """Provide the read-only Job Import audit repository."""

    return SqlAlchemyJobImportQueryRepository(session_factory())


def get_job_import_detail_use_case(
    repository: AbstractJobImportQueryRepository = Depends(
        get_job_import_query_repository
    ),
) -> GetJobImportDetailUseCase:
    return GetJobImportDetailUseCase(repository)


def get_job_query_repository() -> AbstractJobQueryRepository:
    """Provide the read-only Job Pool repository."""

    return SqlAlchemyJobQueryRepository(session_factory())


def get_revise_manual_job_description():
    from app.application.job_queries.manual_description import ReviseManualJobDescription
    from app.repositories.sqlalchemy_manual_job_description import SqlAlchemyManualJobDescription
    return ReviseManualJobDescription(SqlAlchemyManualJobDescription(session_factory()))


def get_set_job_availability_use_case():
    from app.repositories.sqlalchemy_job_availability import SqlAlchemyJobAvailability
    from app.application.job_queries.availability import SetJobAvailabilityUseCase
    return SetJobAvailabilityUseCase(SqlAlchemyJobAvailability(session_factory()))


def get_extract_job_requirements_use_case(
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    workflow: ExtractJobRequirementsWorkflow = Depends(
        get_job_requirement_workflow
    ),
    uow_factory: JobRequirementUnitOfWorkFactory = Depends(
        get_job_requirement_uow_factory
    ),
    repository: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
) -> ExtractJobRequirementsUseCase:
    return ExtractJobRequirementsUseCase(
        jobs=jobs,
        workflow=workflow,
        uow_factory=uow_factory,
        query_repository=repository,
        provider=get_settings().requirement_extractor_provider,
    )


def get_job_requirement_release_query_repository() -> (
    AbstractJobRequirementReleaseQueryRepository
):
    return SqlAlchemyJobRequirementReleaseQueryRepository(session_factory())


def get_job_requirement_release_readiness_use_case(
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    requirements: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
    reviews: AbstractRequirementReviewQueryRepository = Depends(
        get_requirement_review_query_repository
    ),
    traces: AbstractJobRequirementReleaseQueryRepository = Depends(
        get_job_requirement_release_query_repository
    ),
) -> GetJobRequirementReleaseReadinessUseCase:
    return GetJobRequirementReleaseReadinessUseCase(
        jobs=jobs,
        requirements=requirements,
        reviews=reviews,
        traces=traces,
    )


def get_mvp_job_requirement_release_readiness_use_case(
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    requirements: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
    reviews: AbstractRequirementReviewQueryRepository = Depends(
        get_requirement_review_query_repository
    ),
    traces: AbstractJobRequirementReleaseQueryRepository = Depends(
        get_job_requirement_release_query_repository
    ),
) -> GetJobRequirementReleaseReadinessUseCase:
    return GetJobRequirementReleaseReadinessUseCase(
        jobs=jobs,
        requirements=requirements,
        reviews=reviews,
        traces=traces,
        allow_frozen_mvp_without_baseline=True,
        allow_user_confirmation=True,
    )


def get_match_input_readiness_use_case(
    career_context: GetCareerContextReleaseReadinessUseCase = Depends(
        get_career_context_release_readiness_use_case
    ),
    job_requirements: GetJobRequirementReleaseReadinessUseCase = Depends(
        get_mvp_job_requirement_release_readiness_use_case
    ),
) -> GetMatchInputReadinessUseCase:
    return GetMatchInputReadinessUseCase(
        career_context=career_context,
        job_requirements=job_requirements,
    )


def get_job_eligibility_use_case(
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    readiness: GetMatchInputReadinessUseCase = Depends(
        get_match_input_readiness_use_case
    ),
    profiles: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
    requirements: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
) -> EvaluateJobEligibilityUseCase:
    return EvaluateJobEligibilityUseCase(
        jobs=jobs,
        readiness=readiness,
        profiles=profiles,
        requirements=requirements,
    )


def get_job_preparation_bundle_use_case(
    match_inputs: GetMatchInputReadinessUseCase = Depends(get_match_input_readiness_use_case),
    profiles: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
    requirements: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
) -> BuildJobPreparationBundleUseCase:
    return BuildJobPreparationBundleUseCase(
        readiness=GetJobPreparationReadinessUseCase(match_inputs=match_inputs),
        profiles=profiles,
        requirements=requirements,
    )


def get_job_evidence_retrieval_use_case(
    readiness: GetMatchInputReadinessUseCase = Depends(
        get_match_input_readiness_use_case
    ),
    profiles: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
    requirements: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
) -> RetrieveJobEvidenceUseCase:
    return RetrieveJobEvidenceUseCase(
        readiness=readiness,
        profiles=profiles,
        requirements=requirements,
    )


def get_semantic_match_use_case(
    eligibility: EvaluateJobEligibilityUseCase = Depends(get_job_eligibility_use_case),
    evidence: RetrieveJobEvidenceUseCase = Depends(
        get_job_evidence_retrieval_use_case
    ),
    workflow: SemanticMatchWorkflow = Depends(get_semantic_match_workflow),
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
) -> RunJobSemanticMatchUseCase:
    return RunJobSemanticMatchUseCase(
        eligibility=eligibility,
        evidence=evidence,
        workflow=workflow,
        jobs=jobs,
    )


def get_match_report_use_case(
    semantic_match: RunJobSemanticMatchUseCase = Depends(get_semantic_match_use_case),
    eligibility: EvaluateJobEligibilityUseCase = Depends(get_job_eligibility_use_case),
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
) -> BuildJobMatchReportUseCase:
    return BuildJobMatchReportUseCase(
        semantic_match,
        eligibility=eligibility,
        jobs=jobs,
        persistence_ready=lambda: inspect(database_engine()).has_table("match_reports"),
        uow_factory=lambda: SqlAlchemyMatchReportUnitOfWork(session_factory()),
    )


def get_match_report_query_repository() -> AbstractMatchReportQueryRepository:
    return SqlAlchemyMatchReportQueryRepository(session_factory())


def get_application_workspace_repository() -> SqlAlchemyApplicationWorkspaceRepository:
    return SqlAlchemyApplicationWorkspaceRepository(session_factory())


def get_application_timeline_repository() -> SqlAlchemyApplicationTimelineRepository:
    return SqlAlchemyApplicationTimelineRepository(session_factory())


def _atomic_workspace_command(build):
    from app.application.application_workspace.transaction import TransactionalWorkspaceCommand
    from app.repositories.sqlalchemy_workspace_command import SqlAlchemyWorkspaceCommandUnitOfWork
    return TransactionalWorkspaceCommand(lambda: SqlAlchemyWorkspaceCommandUnitOfWork(session_factory()), build)


def get_update_application_status_use_case():
    return _atomic_workspace_command(lambda uow: UpdateApplicationStatusUseCase(
        workspaces=uow.workspaces, timeline=uow.timeline, now=utc_now,
        new_event_id=new_application_timeline_event_id))


def get_resume_variant_repository() -> SqlAlchemyResumeVariantRepository:
    return SqlAlchemyResumeVariantRepository(session_factory())


def get_execution_action_repository() -> SqlAlchemyExecutionActionRepository:
    return SqlAlchemyExecutionActionRepository(session_factory())


def get_career_analysis_facts():
    from app.repositories.sqlalchemy_career_analysis_facts import SqlAlchemyCareerAnalysisFacts

    def readiness_for_session(session):
        @contextmanager
        def borrowed():
            yield session

        match_inputs = get_match_input_readiness_use_case(
            career_context=GetCareerContextReleaseReadinessUseCase(
                SqlAlchemyCareerContextQueryRepository(borrowed)),
            job_requirements=get_mvp_job_requirement_release_readiness_use_case(
                jobs=SqlAlchemyJobQueryRepository(borrowed),
                requirements=SqlAlchemyJobRequirementQueryRepository(borrowed),
                reviews=SqlAlchemyRequirementReviewQueryRepository(borrowed),
                traces=SqlAlchemyJobRequirementReleaseQueryRepository(borrowed),
            ),
        )
        return GetJobPreparationReadinessUseCase(match_inputs=match_inputs)

    return SqlAlchemyCareerAnalysisFacts(session_factory(), readiness_for_session=readiness_for_session)


def get_workspace_saved_preparation(facts=Depends(get_career_analysis_facts)):
    from app.repositories.sqlalchemy_analysis_execution import SqlAlchemyWorkspacePreparationReader
    return SqlAlchemyWorkspacePreparationReader(session_factory(), facts=facts)


def get_start_analysis_execution_use_case(facts=Depends(get_career_analysis_facts)):
    from uuid import uuid4
    from app.application.application_workspace.start_analysis_execution import StartAnalysisExecutionUseCase
    from app.repositories.sqlalchemy_analysis_execution import SqlAlchemyAnalysisExecutionUnitOfWork
    return StartAnalysisExecutionUseCase(uow_factory=lambda: SqlAlchemyAnalysisExecutionUnitOfWork(session_factory(), facts=facts),
        now=utc_now, new_id=lambda: f"exec_{uuid4().hex}")


def get_analysis_execution_query():
    from app.repositories.sqlalchemy_analysis_execution import SqlAlchemyAnalysisExecutionQuery
    return SqlAlchemyAnalysisExecutionQuery(session_factory())


def get_create_study_execution_actions_use_case(
    workspaces: SqlAlchemyApplicationWorkspaceRepository = Depends(get_application_workspace_repository),
    preparation: BuildJobPreparationBundleUseCase = Depends(get_job_preparation_bundle_use_case),
    actions: SqlAlchemyExecutionActionRepository = Depends(get_execution_action_repository),
    saved_preparation=Depends(get_workspace_saved_preparation),
) -> CreateStudyExecutionActionsUseCase:
    return CreateStudyExecutionActionsUseCase(workspaces=workspaces, preparation=preparation, actions=actions, now=utc_now, new_id=new_execution_action_id, saved_preparation=saved_preparation)


def get_update_execution_action_status_use_case():
    return _atomic_workspace_command(lambda uow: UpdateExecutionActionStatusUseCase(
        workspaces=uow.workspaces, actions=uow.actions, timeline=uow.timeline,
        now=utc_now, new_event_id=new_application_timeline_event_id))


def get_evidence_proposal_repository() -> SqlAlchemyEvidenceProposalRepository:
    return SqlAlchemyEvidenceProposalRepository(session_factory())


def get_application_workspace_overview_use_case(
    workspaces: SqlAlchemyApplicationWorkspaceRepository = Depends(get_application_workspace_repository),
    variants: SqlAlchemyResumeVariantRepository = Depends(get_resume_variant_repository),
    actions: SqlAlchemyExecutionActionRepository = Depends(get_execution_action_repository),
    proposals: SqlAlchemyEvidenceProposalRepository = Depends(get_evidence_proposal_repository),
    timeline: SqlAlchemyApplicationTimelineRepository = Depends(get_application_timeline_repository),
):
    from app.application.application_workspace.overview import BuildApplicationWorkspaceOverviewUseCase
    return BuildApplicationWorkspaceOverviewUseCase(
        workspaces=workspaces, variants=variants, actions=actions, proposals=proposals, timeline=timeline,
        analyses=SqlAlchemyCareerAgentCheckpointStore(session_factory()),
    )


def get_create_evidence_proposal_use_case():
    return _atomic_workspace_command(lambda uow: CreateEvidenceProposalUseCase(
        workspaces=uow.workspaces, actions=uow.actions, proposals=uow.proposals,
        now=utc_now, new_id=new_evidence_proposal_id, sources=uow.evidence_sources, profiles=uow.profiles))


def get_evidence_confirmation_audit_use_case(
    workspaces: SqlAlchemyApplicationWorkspaceRepository = Depends(get_application_workspace_repository),
    proposals: SqlAlchemyEvidenceProposalRepository = Depends(get_evidence_proposal_repository),
    timeline: SqlAlchemyApplicationTimelineRepository = Depends(get_application_timeline_repository),
):
    from app.application.application_workspace.evidence_audit import BuildEvidenceConfirmationAuditUseCase
    return BuildEvidenceConfirmationAuditUseCase(
        workspaces=workspaces,
        proposals=proposals,
        timeline=timeline,
    )


def get_confirm_evidence_proposal_use_case():
    from app.application.application_workspace.transaction import SaveProfileInTransaction
    return _atomic_workspace_command(lambda uow: ConfirmEvidenceProposalUseCase(
        workspaces=uow.workspaces, proposals=uow.proposals, profiles=uow.profiles,
        save_profile=SaveProfileInTransaction(uow.profile_writer), timeline=uow.timeline,
        now=utc_now, new_event_id=new_application_timeline_event_id))


def get_interview_mock_question_set_use_case(
    workspaces: SqlAlchemyApplicationWorkspaceRepository = Depends(get_application_workspace_repository),
    preparation: BuildJobPreparationBundleUseCase = Depends(get_job_preparation_bundle_use_case),
    saved_preparation=Depends(get_workspace_saved_preparation),
) -> BuildInterviewMockQuestionSetUseCase:
    return BuildInterviewMockQuestionSetUseCase(workspaces=workspaces, preparation=preparation, saved_preparation=saved_preparation)


def get_review_interview_mock_answer_use_case(
    question_sets: BuildInterviewMockQuestionSetUseCase = Depends(get_interview_mock_question_set_use_case),
    timeline: SqlAlchemyApplicationTimelineRepository = Depends(get_application_timeline_repository),
) -> ReviewInterviewMockAnswerUseCase:
    return ReviewInterviewMockAnswerUseCase(
        question_sets=question_sets,
        timeline=timeline,
        now=utc_now,
        new_event_id=new_application_timeline_event_id,
    )


def get_resume_variant_proposal_use_case(
    workspaces: SqlAlchemyApplicationWorkspaceRepository = Depends(get_application_workspace_repository),
    preparation: BuildJobPreparationBundleUseCase = Depends(get_job_preparation_bundle_use_case),
    saved_preparation=Depends(get_workspace_saved_preparation),
) -> BuildResumeVariantProposalUseCase:
    return BuildResumeVariantProposalUseCase(workspaces=workspaces, preparation=preparation, saved_preparation=saved_preparation)


def get_save_resume_variant_use_case(
    proposals: BuildResumeVariantProposalUseCase = Depends(get_resume_variant_proposal_use_case),
    variants: SqlAlchemyResumeVariantRepository = Depends(get_resume_variant_repository),
    timeline: SqlAlchemyApplicationTimelineRepository = Depends(get_application_timeline_repository),
) -> SaveResumeVariantUseCase:
    return SaveResumeVariantUseCase(
        proposals=proposals,
        variants=variants,
        timeline=timeline,
        now=utc_now,
        new_id=new_resume_variant_id,
        new_event_id=new_application_timeline_event_id,
    )


def get_review_resume_variant_use_case(
    variants: SqlAlchemyResumeVariantRepository = Depends(get_resume_variant_repository),
    proposals: BuildResumeVariantProposalUseCase = Depends(get_resume_variant_proposal_use_case),
) -> ReviewResumeVariantUseCase:
    return ReviewResumeVariantUseCase(variants=variants, proposals=proposals)


def get_create_application_workspace_use_case(
    career_context: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
    requirement_gate: GetJobRequirementReleaseReadinessUseCase = Depends(
        get_mvp_job_requirement_release_readiness_use_case
    ),
    match_reports: AbstractMatchReportQueryRepository = Depends(
        get_match_report_query_repository
    ),
    workspaces: SqlAlchemyApplicationWorkspaceRepository = Depends(
        get_application_workspace_repository
    ),
    timeline: SqlAlchemyApplicationTimelineRepository = Depends(get_application_timeline_repository),
) -> CreateApplicationWorkspaceUseCase:
    return CreateApplicationWorkspaceUseCase(
        career_context=career_context,
        requirement_gate=requirement_gate,
        match_reports=match_reports,
        workspaces=workspaces,
        timeline=timeline,
        now=utc_now,
        new_id=new_application_workspace_id,
        new_event_id=new_application_timeline_event_id,
    )


def get_match_improvement_use_case(
    reports: AbstractMatchReportQueryRepository = Depends(
        get_match_report_query_repository
    ),
    requirements: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
    profiles: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
) -> GetMatchImprovementUseCase:
    return GetMatchImprovementUseCase(reports, requirements, profiles)


def get_list_user_feedback_use_case() -> ListUserFeedbackUseCase:
    return ListUserFeedbackUseCase(
        repository=SqlAlchemyUserFeedbackQueryRepository(session_factory()),
        persistence_readiness=lambda: inspect_user_feedback_persistence_readiness(database_engine()),
    )


def get_list_latest_user_feedback_use_case() -> ListLatestUserFeedbackUseCase:
    return ListLatestUserFeedbackUseCase(
        repository=SqlAlchemyUserFeedbackQueryRepository(session_factory()),
        persistence_readiness=lambda: inspect_user_feedback_persistence_readiness(database_engine()),
    )


def get_target_cohort_candidates_use_case(
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    reports: AbstractMatchReportQueryRepository = Depends(
        get_match_report_query_repository
    ),
) -> ListTargetCohortCandidatesUseCase:
    source = UserFeedbackTargetCohortSourceUseCase(
        feedback_repository=SqlAlchemyUserFeedbackQueryRepository(session_factory()),
        persistence_readiness=lambda: inspect_user_feedback_persistence_readiness(database_engine()),
    )
    return ListTargetCohortCandidatesUseCase(
        source=source,
        jobs=jobs,
        reports=reports,
    )


def get_target_cohort_gap_query_use_case(
    release_gate: GetJobRequirementReleaseReadinessUseCase = Depends(
        get_mvp_job_requirement_release_readiness_use_case
    ),
    requirements: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
    profiles: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
) -> BuildSelectedFeedbackTargetCohortGapDetailsUseCase:
    source = UserFeedbackTargetCohortSourceUseCase(
        feedback_repository=SqlAlchemyUserFeedbackQueryRepository(session_factory()),
        persistence_readiness=lambda: inspect_user_feedback_persistence_readiness(database_engine()),
    )
    creator = CreateTargetCohortUseCase(
        feedback=CreateFeedbackTargetCohortUseCase(source=source),
        manual=CreateManualTargetCohortUseCase(jobs=jobs),
    )
    aggregator = AggregateTargetCohortRequirementsUseCase(
        release_gate=release_gate,
        requirements=requirements,
    )
    return BuildSelectedFeedbackTargetCohortGapDetailsUseCase(
        cohort_creator=creator,
        requirement_aggregator=aggregator,
        profiles=profiles,
    )


def get_user_feedback_match_eval_query_use_case(
    reports: AbstractMatchReportQueryRepository = Depends(
        get_match_report_query_repository
    ),
) -> UserFeedbackMatchEvalQueryUseCase:
    return UserFeedbackMatchEvalQueryUseCase(
        feedback_repository=SqlAlchemyUserFeedbackQueryRepository(session_factory()),
        report_repository=reports,
        persistence_readiness=lambda: inspect_user_feedback_persistence_readiness(database_engine()),
    )


def get_batch_match_execution_use_case(
    readiness: GetMatchInputReadinessUseCase = Depends(get_match_input_readiness_use_case),
    report_runner: BuildJobMatchReportUseCase = Depends(get_match_report_use_case),
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
) -> ExecuteBatchMatchUseCase:
    planner = PlanBatchMatchUseCase(
        readiness_gate=readiness,
        jobs=jobs,
        persistence_ready=lambda: inspect(database_engine()).has_table("match_reports"),
    )
    return ExecuteBatchMatchUseCase(
        planner=planner,
        report_runner=report_runner,
    )


def _failed_offline_requirement_jobs(descriptions: Mapping[str, str]) -> set[str]:
    with session_factory()() as session:
        if not inspect(session.get_bind()).has_table("trace_spans"):
            return set()
        return SqlAlchemyTraceRepository(session).failed_offline_requirement_jobs(descriptions)


def get_batch_match_ranking_use_case(
    reports: AbstractMatchReportQueryRepository = Depends(
        get_match_report_query_repository
    ),
    career_context: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    requirements: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
    requirement_release: GetJobRequirementReleaseReadinessUseCase = Depends(
        get_mvp_job_requirement_release_readiness_use_case
    ),
) -> BatchRankMatchReportsUseCase:
    return BatchRankMatchReportsUseCase(
        report_repository=reports,
        career_context_repository=career_context,
        job_repository=jobs,
        requirement_repository=requirements,
        requirement_release=requirement_release,
        persistence_ready=lambda: inspect(database_engine()).has_table("match_reports"),
        failed_requirement_jobs=_failed_offline_requirement_jobs,
    )


def get_create_user_feedback_use_case(
    reports: AbstractMatchReportQueryRepository = Depends(
        get_match_report_query_repository
    ),
    current_reports: BatchRankMatchReportsUseCase = Depends(
        get_batch_match_ranking_use_case
    ),
) -> CreateUserFeedbackUseCase:
    return CreateUserFeedbackUseCase(
        reports=reports,
        current_reports=current_reports,
        persistence_readiness=lambda: inspect_user_feedback_persistence_readiness(database_engine()),
        uow_factory=lambda: SqlAlchemyUserFeedbackUnitOfWork(session_factory()),
    )


def get_match_blocker_summary_use_case(
    ranking: BatchRankMatchReportsUseCase = Depends(get_batch_match_ranking_use_case),
    requirements: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
) -> BuildMatchBlockerSummaryUseCase:
    return BuildMatchBlockerSummaryUseCase(
        ranking=ranking,
        requirements=requirements,
    )


def get_latest_job_requirements_use_case(
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    repository: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
) -> GetLatestJobRequirementsUseCase:
    return GetLatestJobRequirementsUseCase(jobs=jobs, repository=repository)


def get_job_requirement_extraction_use_case(
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    repository: AbstractJobRequirementQueryRepository = Depends(
        get_job_requirement_query_repository
    ),
) -> GetJobRequirementExtractionUseCase:
    return GetJobRequirementExtractionUseCase(jobs=jobs, repository=repository)


def get_list_jobs_use_case(
    repository: AbstractJobQueryRepository = Depends(get_job_query_repository),
) -> ListJobsUseCase:
    return ListJobsUseCase(repository)


def get_recommendation_coverage_use_case(
    jobs: ListJobsUseCase = Depends(get_list_jobs_use_case),
    match_inputs: GetMatchInputReadinessUseCase = Depends(
        get_match_input_readiness_use_case
    ),
    ranking: BatchRankMatchReportsUseCase = Depends(get_batch_match_ranking_use_case),
    career_context: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
) -> BuildRecommendationCoverageUseCase:
    return BuildRecommendationCoverageUseCase(
        jobs=jobs,
        match_inputs=match_inputs,
        ranking=ranking,
        career_context=career_context,
    )


def get_requirement_batch_execution_use_case(
    coverage: BuildRecommendationCoverageUseCase = Depends(
        get_recommendation_coverage_use_case
    ),
    extraction_runner: ExtractJobRequirementsUseCase = Depends(
        get_extract_job_requirements_use_case
    ),
) -> ExecuteRequirementBatchUseCase:
    return ExecuteRequirementBatchUseCase(
        coverage=coverage,
        extraction_runner=extraction_runner,
    )


def get_career_agent_entrypoint(
    career_context: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    ranking: BatchRankMatchReportsUseCase = Depends(get_batch_match_ranking_use_case),
    target_cohort_gaps: BuildSelectedFeedbackTargetCohortGapDetailsUseCase = Depends(
        get_target_cohort_gap_query_use_case
    ),
    job_preparation: BuildJobPreparationBundleUseCase = Depends(
        get_job_preparation_bundle_use_case
    ),
) -> CareerAgentEntrypoint:
    context_builder = CareerAgentContextBuilder(
        career_context=career_context,
        jobs=jobs,
    )
    tools = CareerAgentToolRegistry(
        ranking=ranking,
        target_cohort_gaps=target_cohort_gaps,
        job_preparation=job_preparation,
    )
    return CareerAgentEntrypoint(context_builder=context_builder, tools=tools)


def get_career_agent_runtime(
    entrypoint: CareerAgentEntrypoint = Depends(get_career_agent_entrypoint),
) -> CareerAgentRuntime:
    return WorkflowCareerAgentRuntime(entrypoint=entrypoint)


def get_career_agent_hitl_service(
    career_context: AbstractCareerContextQueryRepository = Depends(
        get_career_context_query_repository
    ),
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    ranking: BatchRankMatchReportsUseCase = Depends(get_batch_match_ranking_use_case),
    match_inputs: GetMatchInputReadinessUseCase = Depends(get_match_input_readiness_use_case),
    target_cohort_gaps: BuildSelectedFeedbackTargetCohortGapDetailsUseCase = Depends(
        get_target_cohort_gap_query_use_case
    ),
    job_preparation: BuildJobPreparationBundleUseCase = Depends(
        get_job_preparation_bundle_use_case
    ),
) -> CareerAgentHitlService:
    from app.application.saved_career_analysis import BuildSavedCareerAnalysisUseCase
    analysis = BuildSavedCareerAnalysisUseCase(
        facts=get_career_analysis_facts(),
        gaps=target_cohort_gaps, preparation=job_preparation)
    settings = get_settings()
    context_builder = CareerAgentContextBuilder(career_context=career_context, jobs=jobs)
    tools = CareerAgentToolRegistry(
        ranking=ranking,
        target_cohort_gaps=target_cohort_gaps,
        job_preparation=job_preparation,
    )
    checkpoints = SqlAlchemyCareerAgentCheckpointStore(session_factory(), legacy_path=None if current_database.get() else settings.career_agent_checkpoint_path)
    from app.agent.graph.update_matching import UpdateMatchingExecutor
    from app.application.rule_match import BuildPinnedRuleMatch
    from app.repositories.sqlalchemy_analysis_update import SqlAlchemyAnalysisUpdateReader
    from app.repositories.sqlalchemy_update_match_facts import SqlAlchemyUpdateMatchFacts
    update_executor = UpdateMatchingExecutor(facts=SqlAlchemyUpdateMatchFacts(
        reader=SqlAlchemyAnalysisUpdateReader(session_factory()), readiness=match_inputs), matcher=BuildPinnedRuleMatch())
    return CareerAgentHitlService(
        checkpoints=checkpoints,
        context_builder=context_builder,
        tool_registry=tools,
        analysis=analysis,
        update_planner=get_analysis_update_plan_use_case(readiness=match_inputs),
        update_executor=update_executor,
    )


def get_match_review_readiness_use_case(
    jobs: ListJobsUseCase = Depends(get_list_jobs_use_case),
    match_inputs: GetMatchInputReadinessUseCase = Depends(
        get_match_input_readiness_use_case
    ),
) -> GetMatchReviewReadinessUseCase:
    return GetMatchReviewReadinessUseCase(
        jobs=jobs,
        match_inputs=match_inputs,
        persistence_ready=lambda: inspect(database_engine()).has_table("match_reports"),
    )


def get_get_job_use_case(
    repository: AbstractJobQueryRepository = Depends(get_job_query_repository),
) -> GetJobUseCase:
    return GetJobUseCase(repository)


def get_import_jobs_use_case(
    uow_factory: UnitOfWorkFactory = Depends(get_uow_factory),
) -> ImportJobsUseCase:
    """Assemble the HTTP adapter around the stable application use case."""

    return ImportJobsUseCase(uow_factory)


def get_confirm_job_requirements_use_case():
    from app.application.job_requirements.confirmation import ConfirmJobRequirementsUseCase
    from app.repositories.sqlalchemy_requirement_confirmation import SqlAlchemyRequirementConfirmationUnitOfWork
    return ConfirmJobRequirementsUseCase(lambda: SqlAlchemyRequirementConfirmationUnitOfWork(session_factory()))


def get_match_report_history_use_case(
    reports: AbstractMatchReportQueryRepository = Depends(get_match_report_query_repository),
    context: AbstractCareerContextQueryRepository = Depends(get_career_context_query_repository),
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
    requirements: AbstractJobRequirementQueryRepository = Depends(get_job_requirement_query_repository),
    requirement_release: GetJobRequirementReleaseReadinessUseCase = Depends(get_mvp_job_requirement_release_readiness_use_case),
):
    from app.application.match_report_history import GetMatchReportHistoryUseCase

    return GetMatchReportHistoryUseCase(
        reports=reports,
        context=context,
        jobs=jobs,
        requirements=requirements,
        requirement_release=requirement_release,
        persistence_ready=lambda: inspect(database_engine()).has_table("match_reports"),
    )


def get_workbench_query(facts=Depends(get_career_analysis_facts)):
    from app.repositories.sqlalchemy_workbench import SqlAlchemyWorkbenchQuery
    return SqlAlchemyWorkbenchQuery(session_factory(), facts=facts)


def get_workbench_use_case(facts=Depends(get_career_analysis_facts)):
    from app.application.workbench import GetWorkbenchUseCase
    from app.repositories.sqlalchemy_workbench import SqlAlchemyWorkbenchQuery
    return GetWorkbenchUseCase(SqlAlchemyWorkbenchQuery(session_factory(), facts=facts))


def get_evidence_context_query():
    from app.repositories.sqlalchemy_evidence_sources import SqlAlchemyEvidenceContextQuery
    return SqlAlchemyEvidenceContextQuery(session_factory())


def get_reconsider_evidence_proposal_use_case():
    from app.application.application_workspace.evidence_proposal import ReconsiderEvidenceProposalUseCase
    def build(uow):
        creator = CreateEvidenceProposalUseCase(workspaces=uow.workspaces, actions=uow.actions,
            proposals=uow.proposals, now=utc_now, new_id=new_evidence_proposal_id,
            sources=uow.evidence_sources, profiles=uow.profiles)
        return ReconsiderEvidenceProposalUseCase(proposals=uow.proposals, creator=creator)
    return _atomic_workspace_command(build)


def get_analysis_update_plan_use_case(readiness=Depends(get_match_input_readiness_use_case)):
    from app.application.analysis_update import PlanAnalysisUpdateUseCase
    from app.repositories.sqlalchemy_analysis_update import SqlAlchemyAnalysisUpdateReader
    return PlanAnalysisUpdateUseCase(reader=SqlAlchemyAnalysisUpdateReader(session_factory()), readiness=readiness)


def get_analysis_comparison_use_case():
    from app.application.analysis_comparison import CompareSavedAnalysesUseCase
    from app.repositories.sqlalchemy_analysis_comparison import SqlAlchemyAnalysisComparisonReader
    return CompareSavedAnalysesUseCase(SqlAlchemyAnalysisComparisonReader(session_factory()))


def get_authorized_requirement_extraction():
    from app.application.job_requirements.authorized import AuthorizedRequirementExtraction
    from app.llm.authorized_requirement_factory import authorized_extractor_factory
    from app.repositories.sqlalchemy_requirement_call import SqlAlchemyRequirementCalls, AuthorizedRequirementUnitOfWork
    from app.byok.context import model_settings
    from app.byok.calls import transport_factory
    from app.byok.product import ConnectionBoundary
    configured = model_settings(get_settings())
    trusted_gateway = (
        not configured.byok_connection_version
        and ConnectionBoundary(None).uses_local_requirement_gateway()
    )
    journal = SqlAlchemyRequirementCalls(session_factory())
    return AuthorizedRequirementExtraction(settings=configured,
        jobs=get_job_query_repository(), requirements=get_job_requirement_query_repository(),
        journal=journal, uow_factory=lambda action_id: AuthorizedRequirementUnitOfWork(session_factory(), action_id),
        traces=get_trace_uow_factory(), extractor_factory=authorized_extractor_factory(
            configured, journal, trusted_gateway=trusted_gateway,
            **({"transport_factory": transport_factory()} if transport_factory() else {})))


def get_authorized_semantic_match(
    eligibility: EvaluateJobEligibilityUseCase = Depends(get_job_eligibility_use_case),
    evidence: RetrieveJobEvidenceUseCase = Depends(get_job_evidence_retrieval_use_case),
    jobs: AbstractJobQueryRepository = Depends(get_job_query_repository),
):
    from app.application.semantic_match.authorized import AuthorizedSemanticMatch
    from app.llm.authorized_semantic_factory import authorized_semantic_factory
    from app.repositories.sqlalchemy_semantic_call import SqlAlchemySemanticCalls, AuthorizedSemanticUnitOfWork
    from app.byok.context import model_settings
    from app.byok.calls import transport_factory
    configured = model_settings(get_settings())
    journal = SqlAlchemySemanticCalls(session_factory())
    return AuthorizedSemanticMatch(settings=configured, context=get_career_context_query_repository(),
        requirements=get_job_requirement_query_repository(), eligibility=eligibility, evidence=evidence,
        jobs=jobs, journal=journal,
        uow_factory=lambda action: AuthorizedSemanticUnitOfWork(session_factory(), action),
        traces=get_trace_uow_factory(), matcher_factory=authorized_semantic_factory(configured, journal, **({"transport_factory": transport_factory()} if transport_factory() else {})))
