import "server-only";
import {forwardBackendResponse} from "@/lib/proxy-response";
import {cookies} from "next/headers";
import {DEMO_COOKIE, demoBackendHeaders, publicDemoEnabled} from "@/lib/public-demo";
import {createHmac} from "node:crypto";
import {WORKSPACE_SESSION_COOKIE, cloudIdentityHeaders} from "@/lib/cloud-api-identity";
import {readWorkspaceOwner} from "@/lib/cloud-auth";
import {hostingOrigin, isPrivateWorkspaceBuild} from "@/lib/workspace-path";
import {isSystemReadiness, type SystemReadiness} from "@/lib/system-readiness";

import type {
  ApiErrorBody,
  ApplicationExecutionAction,
  AnalysisExecutionResult,
  ApplicationEvidenceProposal,
  ApplicationTimelineEvent,
  ApplicationResumeVariant,
  ApplicationResumeVariantProposal,
  ApplicationInterviewQuestionSet,
  ApplicationWorkspaceOverview,
  BatchMatchRanking,
  CareerContextReleaseReadiness,
  MatchBlockerSummary,
  MatchImprovement,
  MatchReviewReadiness,
  RecommendationCoverage,
  JobDetail,
  JobDescriptionObservations,
  MatchReportHistory,
  JobEligibilityResult,
  JobImportDetail,
  JobPreparationBundle,
  AcceptedProfileEvalBaseline,
  JobPage,
  JobRequirementExtraction,
  JobMatchInputReadiness,
  JobRequirementReleaseReadiness,
  ProfileEvalRunDetail,
  ProfileEvalRunPage,
  AcceptedRequirementEvalBaseline,
  AcceptedRequirementReviewBaseline,
  MvpQualityStatus,
  RequirementEvalRunDetail,
  RequirementEvalRunPage,
  RequirementAcceptanceReadiness,
  RequirementAcceptanceRunDetail,
  RequirementAcceptanceRunPage,
  RequirementReviewBatchDetail,
  RequirementReviewBatchPage,
  RequirementReviewCandidatePage,
  SearchIntent,
  UserFeedbackHistory,
  UserProfile,
} from "@/lib/contracts";

export class BackendApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "BackendApiError";
  }
}

export function backendBaseUrl(): string {
  if (isPrivateWorkspaceBuild()) {
    const origin = hostingOrigin(process.env.JOBLENS_CLOUD_BACKEND_URL);
    if (!origin) throw new BackendApiError(503, "workspace_unavailable", "JobLens 暂时不可用，请稍后再打开。");
    return origin;
  }
  return (process.env.JOBLENS_BACKEND_URL ?? "http://127.0.0.1:8000").replace(
    /\/$/,
    "",
  );
}

async function publicError(response: Response): Promise<BackendApiError> {
  try {
    const body = (await response.json()) as Partial<ApiErrorBody> & {detail?: unknown};
    // Recognize this actionable legacy detail without exposing arbitrary server text.
    const staleDetail = body.detail === "application_workspace_facts_stale" ? body.detail : undefined;
    const code = body.error?.code ?? staleDetail ?? "backend_request_failed";
    const message = body.error?.message ?? `Backend request failed (${response.status}).`;
    return new BackendApiError(response.status, code, message);
  } catch {
    return new BackendApiError(
      response.status,
      "backend_request_failed",
      `Backend request failed (${response.status}).`,
    );
  }
}

export async function backendResponse(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const reading = method === "GET" || method === "HEAD";
  // Never impose a UI timeout or retry on mutations: a missing reply cannot establish that nothing was saved.
  const readDeadline = reading && !init?.signal ? AbortSignal.timeout(15000) : undefined;
  try {
    const privateBuild = isPrivateWorkspaceBuild();
    const base = backendBaseUrl();
    const headers = new Headers(init?.headers);
    if (!headers.has("accept")) headers.set("Accept", "application/json");
    let target = `${base}${path}`;
    const modelRequest = path.startsWith("/api/v1/ai/") || /^\/api\/v1\/jobs\/[^/]+\/(semantic|requirement)-call/.test(path);
    if (privateBuild) {
      const owner = await readWorkspaceOwner();
      if (!owner) throw new BackendApiError(401, "workspace_sign_in_required", "登录已结束，请重新登录 JobLens。");
      const url = new URL(path, base);
      if (url.origin !== base || url.hash) throw new Error("Invalid workspace path");
      const secret = process.env.JOBLENS_CLOUD_PROXY_SECRET ?? "";
      const session = modelRequest && (await cookies()).get(WORKSPACE_SESSION_COOKIE)?.value;
      const connection = session ? createHmac("sha256", secret).update("model:" + session).digest("hex") : "";
      for (const [name, value] of Object.entries(cloudIdentityHeaders(secret, owner, method, url.pathname + url.search, Date.now(), connection))) headers.set(name, value);
      target = url.href;
    } else if (publicDemoEnabled()) {
      for (const [name, value] of Object.entries(demoBackendHeaders((await cookies()).get(DEMO_COOKIE)?.value))) headers.set(name, value);
    }
    if (!privateBuild && modelRequest && process.env.JOBLENS_LOCAL_PRODUCT === "1") {
      const id = (await cookies()).get("jl_model")?.value;
      if (id && /^[0-9a-f]{64}$/.test(id)) headers.set("X-Joblens-Connection", id);
    }
    return await fetch(target, {
      ...init,
      signal: init?.signal ?? readDeadline,
      cache: "no-store",
      headers,
      ...(privateBuild && {redirect: "error"}),
    });
  } catch (error) {
    if (error instanceof BackendApiError) throw error;
    if (reading && (readDeadline?.aborted || (error instanceof Error && error.name === "TimeoutError"))) {
      throw new BackendApiError(504, "backend_read_timeout", "未能及时读取内容；可以重新读取。");
    }
    throw new BackendApiError(
      503,
      "backend_unavailable",
      isPrivateWorkspaceBuild() ? "暂时无法连接 JobLens。请稍后重新查看处理结果，不会自动重复提交。" :
        publicDemoEnabled() ? "演示服务可能正在唤醒，请稍后重新检查；不会自动重跑分析。" : "JobLens Backend 暂时不可用，请确认 FastAPI 已启动。",
    );
  }
}

/** Preserve actionable transport errors at same-origin recovery endpoints. */
export async function backendProxyResponse(path: string, init?: RequestInit): Promise<Response> {
  try {
    return forwardBackendResponse(await backendResponse(path, init));
  } catch (error) {
    if (!(error instanceof BackendApiError)) throw error;
    return new Response(JSON.stringify({error: {code: error.code, message: error.message}}), {
      status: error.status, headers: {"Content-Type": "application/json"},
    });
  }
}

export async function backendJson<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await backendResponse(path, init);
  if (!response.ok) {
    throw await publicError(response);
  }
  return (await response.json()) as T;
}

export async function fetchSystemReadiness(): Promise<SystemReadiness> {
  const response = await backendResponse("/api/v1/readiness", {signal: AbortSignal.timeout(isPrivateWorkspaceBuild() ? 10000 : 5000)});
  if (response.status !== 200 && response.status !== 503) throw await publicError(response);
  let body: unknown;
  try { body = await response.json(); } catch { body = null; }
  if (!isSystemReadiness(body) || body.ready !== response.ok) {
    throw new BackendApiError(503, "readiness_unavailable", "暂时无法确认运行环境，请检查后端版本。");
  }
  return body;
}

export function fetchJobPage(query: URLSearchParams): Promise<JobPage> {
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return backendJson<JobPage>(`/api/v1/jobs${suffix}`);
}

export function fetchJobDetail(jobId: string): Promise<JobDetail> {
  return backendJson<JobDetail>(`/api/v1/jobs/${encodeURIComponent(jobId)}`);
}

export function fetchJobDescriptionObservations(jobId: string): Promise<JobDescriptionObservations> {
  return backendJson<JobDescriptionObservations>(`/api/v1/jobs/${encodeURIComponent(jobId)}/description-observations`);
}

export function fetchMatchRanking(
  jobIds: readonly string[],
  options: {includeBlocked?: boolean; topN?: number} = {},
): Promise<BatchMatchRanking> {
  const query = new URLSearchParams();
  for (const jobId of jobIds) {
    query.append("jobId", jobId);
  }
  if (options.includeBlocked !== undefined) {
    query.set("includeBlocked", String(options.includeBlocked));
  }
  if (options.topN !== undefined) {
    query.set("topN", String(options.topN));
  }
  return backendJson<BatchMatchRanking>(`/api/v1/match-ranking?${query.toString()}`);
}

export function fetchMatchBlockerSummary(
  jobIds: readonly string[],
): Promise<MatchBlockerSummary> {
  const query = new URLSearchParams();
  for (const jobId of jobIds) {
    query.append("jobId", jobId);
  }
  return backendJson<MatchBlockerSummary>(`/api/v1/match-blockers?${query.toString()}`);
}

export function fetchMatchImprovement(
  jobId: string,
  currentReportId: string,
): Promise<MatchImprovement> {
  const query = new URLSearchParams({jobId, currentReportId});
  return backendJson<MatchImprovement>(`/api/v1/match-improvement?${query.toString()}`);
}

/** Read only the existing job-specific readiness contract, never the review sample. */
export function fetchJobMatchInputReadiness(jobId: string): Promise<JobMatchInputReadiness> {
  return backendJson(`/api/v1/jobs/${encodeURIComponent(jobId)}/match-input-readiness`);
}

export function fetchMatchReviewReadiness(): Promise<MatchReviewReadiness> {
  return backendJson<MatchReviewReadiness>("/api/v1/match-review/readiness");
}

export function fetchRecommendationCoverage(): Promise<RecommendationCoverage> {
  return backendJson<RecommendationCoverage>("/api/v1/recommendation-coverage");
}

export function fetchJobEligibility(jobId: string): Promise<JobEligibilityResult> {
  return backendJson<JobEligibilityResult>(
    `/api/v1/jobs/${encodeURIComponent(jobId)}/eligibility`,
  );
}

export function fetchLatestUserFeedback(matchReportIds: string[]): Promise<UserFeedbackHistory> {
  const query = new URLSearchParams();
  for (const matchReportId of matchReportIds) query.append("matchReportId", matchReportId);
  return backendJson<UserFeedbackHistory>(`/api/v1/user-feedback/latest?${query.toString()}`);
}

export function fetchUserFeedbackHistory(matchReportId: string): Promise<UserFeedbackHistory> {
  const query = new URLSearchParams({matchReportId});
  return backendJson<UserFeedbackHistory>(`/api/v1/user-feedback?${query.toString()}`);
}

export function fetchAnalysisExecution(threadId: string): Promise<{execution: AnalysisExecutionResult | null}> {
  return backendJson(`/api/v1/career-agent/runs/${encodeURIComponent(threadId)}/execution`);
}

export function fetchApplicationWorkspaceOverview(workspaceId: string): Promise<ApplicationWorkspaceOverview> {
  return backendJson<ApplicationWorkspaceOverview>(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/overview`);
}

export function fetchApplicationInterviewQuestions(workspaceId: string): Promise<ApplicationInterviewQuestionSet> {
  return backendJson<ApplicationInterviewQuestionSet>(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/interview/questions`);
}

export function fetchApplicationResumeVariantProposal(workspaceId: string): Promise<ApplicationResumeVariantProposal> {
  return backendJson<ApplicationResumeVariantProposal>(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/resume-variant/proposal`);
}

export async function fetchApplicationResumeVariants(workspaceId: string): Promise<ApplicationResumeVariant[]> {
  return backendJson<ApplicationResumeVariant[]>(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/resume-variants`);
}

export function fetchApplicationActions(workspaceId: string): Promise<ApplicationExecutionAction[]> {
  return backendJson<ApplicationExecutionAction[]>(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/actions`);
}

export function fetchApplicationEvidenceProposals(workspaceId: string): Promise<ApplicationEvidenceProposal[]> {
  return backendJson<ApplicationEvidenceProposal[]>(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/evidence-proposals`);
}

export function fetchApplicationTimeline(workspaceId: string): Promise<ApplicationTimelineEvent[]> {
  return backendJson<ApplicationTimelineEvent[]>(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/timeline`);
}

export function fetchJobPreparation(jobId: string): Promise<JobPreparationBundle> {
  return backendJson<JobPreparationBundle>(
    `/api/v1/job-preparation/${encodeURIComponent(jobId)}`,
  );
}

export function fetchLatestJobRequirements(
  jobId: string,
): Promise<JobRequirementExtraction | null> {
  return optionalJson<JobRequirementExtraction>(
    `/api/v1/jobs/${encodeURIComponent(jobId)}/requirements`,
  );
}

export function fetchJobRequirementReleaseReadiness(
  jobId: string,
): Promise<JobRequirementReleaseReadiness> {
  return backendJson<JobRequirementReleaseReadiness>(
    `/api/v1/jobs/${encodeURIComponent(jobId)}/requirement-release-readiness`,
  );
}

export function fetchJobRequirementExtraction(
  jobId: string,
  extractionId: string,
): Promise<JobRequirementExtraction> {
  return backendJson<JobRequirementExtraction>(
    `/api/v1/jobs/${encodeURIComponent(jobId)}/requirement-extractions/${encodeURIComponent(extractionId)}`,
  );
}

export function fetchImportDetail(importId: string): Promise<JobImportDetail> {
  return backendJson<JobImportDetail>(
    `/api/v1/job-imports/${encodeURIComponent(importId)}`,
  );
}

async function optionalJson<T>(path: string): Promise<T | null> {
  try {
    return await backendJson<T>(path);
  } catch (error) {
    if (error instanceof BackendApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

export function fetchCurrentProfile(): Promise<UserProfile | null> {
  return optionalJson<UserProfile>("/api/v1/profile");
}

export function fetchCurrentSearchIntent(): Promise<SearchIntent | null> {
  return optionalJson<SearchIntent>("/api/v1/search-intent");
}

export function fetchCareerContextReleaseReadiness(): Promise<CareerContextReleaseReadiness> {
  return backendJson<CareerContextReleaseReadiness>(
    "/api/v1/career-context/release-readiness",
  );
}

export function fetchProfileEvalRuns(
  limit = 20,
  offset = 0,
): Promise<ProfileEvalRunPage> {
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  return backendJson<ProfileEvalRunPage>(`/api/v1/profile-evals?${query}`);
}

export function fetchProfileEvalRun(
  evalRunId: string,
): Promise<ProfileEvalRunDetail> {
  return backendJson<ProfileEvalRunDetail>(
    `/api/v1/profile-evals/${encodeURIComponent(evalRunId)}`,
  );
}

export function fetchAcceptedProfileEvalBaseline(): Promise<AcceptedProfileEvalBaseline | null> {
  return optionalJson<AcceptedProfileEvalBaseline>(
    "/api/v1/profile-evals/baseline/accepted",
  );
}

export function fetchMvpQualityStatus(): Promise<MvpQualityStatus> {
  return backendJson<MvpQualityStatus>("/api/v1/requirement-evals/mvp-quality-status");
}

export function fetchRequirementEvalRuns(
  limit = 20,
  offset = 0,
): Promise<RequirementEvalRunPage> {
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  return backendJson<RequirementEvalRunPage>(
    `/api/v1/requirement-evals?${query}`,
  );
}

export function fetchRequirementEvalRun(
  evalRunId: string,
): Promise<RequirementEvalRunDetail> {
  return backendJson<RequirementEvalRunDetail>(
    `/api/v1/requirement-evals/${encodeURIComponent(evalRunId)}`,
  );
}

export function fetchAcceptedRequirementEvalBaseline(): Promise<AcceptedRequirementEvalBaseline | null> {
  return optionalJson<AcceptedRequirementEvalBaseline>(
    "/api/v1/requirement-evals/baseline/accepted",
  );
}

export function fetchRequirementAcceptanceReadiness(
  query: URLSearchParams,
): Promise<RequirementAcceptanceReadiness> {
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return backendJson<RequirementAcceptanceReadiness>(
    `/api/v1/requirement-acceptance-runs/readiness${suffix}`,
  );
}

export function fetchRequirementAcceptanceRuns(
  limit = 20,
  offset = 0,
): Promise<RequirementAcceptanceRunPage> {
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  return backendJson<RequirementAcceptanceRunPage>(
    `/api/v1/requirement-acceptance-runs?${query}`,
  );
}

export function fetchRequirementAcceptanceRun(
  runId: string,
): Promise<RequirementAcceptanceRunDetail> {
  return backendJson<RequirementAcceptanceRunDetail>(
    `/api/v1/requirement-acceptance-runs/${encodeURIComponent(runId)}`,
  );
}

export function fetchRequirementReviewCandidates(
  limit = 100,
  offset = 0,
): Promise<RequirementReviewCandidatePage> {
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  return backendJson<RequirementReviewCandidatePage>(
    `/api/v1/requirement-review-batches/candidates?${query}`,
  );
}

export function fetchRequirementReviewBatches(
  limit = 20,
  offset = 0,
): Promise<RequirementReviewBatchPage> {
  const query = new URLSearchParams({
    limit: String(limit),
    offset: String(offset),
  });
  return backendJson<RequirementReviewBatchPage>(
    `/api/v1/requirement-review-batches?${query}`,
  );
}

export function fetchRequirementReviewBatch(
  batchId: string,
): Promise<RequirementReviewBatchDetail> {
  return backendJson<RequirementReviewBatchDetail>(
    `/api/v1/requirement-review-batches/${encodeURIComponent(batchId)}`,
  );
}

export function fetchAcceptedRequirementReviewBaseline(): Promise<AcceptedRequirementReviewBaseline> {
  return backendJson<AcceptedRequirementReviewBaseline>(
    "/api/v1/requirement-review-batches/accepted-baseline",
  );
}


export function fetchMatchReportHistory(jobId: string): Promise<MatchReportHistory> {
  return backendJson<MatchReportHistory>(`/api/v1/jobs/${encodeURIComponent(jobId)}/match-reports`);
}

export function fetchWorkspaceSavedPreparation(workspaceId: string): Promise<import("./contracts").WorkspaceSavedPreparation> {
  return backendJson(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/preparation`);
}

export async function fetchWorkbench(): Promise<import("@/lib/workbench").Workbench> {
  return backendJson("/api/v1/workbench");
}


export function fetchApplicationEvidenceContext(workspaceId: string): Promise<import("@/lib/contracts").ApplicationEvidenceContext> {
  return backendJson(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/evidence-context`);
}

export function fetchLegacyWorkspaceAnalysisPlan(workspaceId: string): Promise<import('./contracts').LegacyWorkspaceAnalysisPlan> {
  return backendJson(`/api/v1/application-workspaces/${encodeURIComponent(workspaceId)}/analysis-plan`);
}

export function fetchWorkbenchWorkspacePage(offset: number): Promise<{items: import("@/lib/workbench").Workbench["snapshot"]["workspaces"]; offset: number; hasMore: boolean}> {
  return backendJson(`/api/v1/workbench/workspaces?offset=${offset}`);
}
