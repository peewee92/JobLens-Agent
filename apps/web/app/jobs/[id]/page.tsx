import {personalProduct} from "@/lib/product";
import {PersonalAnalysis} from "@/components/personal-analysis";
import {localRequirementGatewayEnabled} from "@/lib/personal-analysis";
import {jobCatalogPath, jobCatalogRowId, withJobCatalogReturn} from "@/lib/job-catalog-return";
import {gapScope, gapScopeHref, withGapReturn} from "@/lib/gap-scope";
import {createHash} from "node:crypto";
import {JobDescriptionEditor} from "@/components/job-description-editor";
import {descriptionSavedQuery} from "@/lib/job-description-save";
import {publicDemoEnabled} from "@/lib/public-demo";
import {isPrivateWorkspaceBuild} from "@/lib/workspace-path";
import type {CareerContextReleaseReadiness} from "@/lib/contracts";
import {careerContextReleaseBlockerCopy} from "@/lib/career-context";
import {JobReportComparison} from "@/components/job-report-comparison";
import {JobDescriptionObservationsView} from "@/components/job-description-observations";
import {JobAvailabilityControl} from "@/components/job-availability-control";
import {JobFactReviewPanel} from "@/components/job-fact-review-panel";
import {validImportMatchInputs} from "@/lib/import-match-readiness";
import {PreferenceCheckList} from "@/components/preference-check-list";
import Link from "next/link";
import {PagedRecords} from "@/components/paged-records";
import {Badge} from "@/components/ui/primitives";
import {agentScopeHref, jobDetailWithAgentScope, parseAgentScope, profileWithAgentScope} from "@/lib/agent-job-scope";
import {runHref, validThreadReference} from "@/lib/career-agent-commands";
import {notFound} from "next/navigation";

import {JobMatchReportPanel} from "@/components/job-match-report-panel";
import {JobRequirementExtractButton} from "@/components/job-requirement-extract-button";
import {JobRequirementReviewList} from "@/components/job-requirement-review-list";
import {JobRequirementConfirmation} from "@/components/job-requirement-confirmation";
import {RemoteStatusPill} from "@/components/status-pill";
import {ServiceError} from "@/components/service-error";
import {
  BackendApiError,
  fetchCurrentProfile,
  fetchJobDetail,
  fetchJobDescriptionObservations,
  fetchMatchReportHistory,
  fetchJobEligibility,
  fetchJobMatchInputReadiness,
  fetchJobRequirementExtraction,
  fetchLatestJobRequirements,
} from "@/lib/backend";
import {
  eligibilityDescriptions,
  eligibilityLabels,
  groupEligibilityRequirements,
  requirementFitLabels,
} from "@/lib/eligibility";
import {formatDateTime, formatSalary, jobSourceLabels} from "@/lib/format";
import {userFacingErrorCode} from "@/lib/user-facing-errors";
import {
  requirementImportanceLabel,
  requirementCapabilityLabel,
  jobDescriptionIssue,
  matchReportSourceReferences,
  requirementReleaseBlockerCopy,
  requirementReleaseLabel,
  requirementTypeLabel,
} from "@/lib/job-requirements";

export const dynamic = "force-dynamic";

export default async function JobDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{id: string}>;
  searchParams: Promise<{requirementExtractionError?: string; reportId?: string; gapJobId?: string | string[]; scopeJobId?: string | string[]; returnThreadId?: string | string[]; returnJobs?: string | string[]; [descriptionSavedQuery]?: string | string[]}>;
}) {
  const {id} = await params;
  const {requirementExtractionError, reportId, gapJobId, scopeJobId, returnThreadId, returnJobs, [descriptionSavedQuery]: savedRevision} = await searchParams;
  const agentScope = parseAgentScope(scopeJobId);
  const retainedScope = agentScope?.includes(id) ? agentScope : null;
  const gapIds = gapScope(gapJobId);
  const detailPath = withGapReturn(retainedScope ? jobDetailWithAgentScope(id, retainedScope) : `/jobs/${encodeURIComponent(id)}`, gapIds);
  const catalogPath = jobCatalogPath(returnJobs);
  const detailHref = withJobCatalogReturn(validThreadReference(returnThreadId) ? `${detailPath}${detailPath.includes("?") ? "&" : "?"}${new URLSearchParams({returnThreadId})}` : detailPath, catalogPath);
  function reportHref(report: string) {
    return `${detailHref}${detailHref.includes("?") ? "&" : "?"}${new URLSearchParams({reportId: report})}`;
  }
  let job;
  try {
    job = await fetchJobDetail(id);
  } catch (caught) {
    if (caught instanceof BackendApiError && caught.status === 404) {
      notFound();
    }
    const message =
      caught instanceof BackendApiError
        ? userFacingErrorCode(caught.code, "暂时无法读取岗位详情，请稍后重试。")
        : "暂时无法读取岗位详情，请稍后重试。";
    return <ServiceError message={message} />;
  }

  // Start independent reads together; any failed read still blocks only its dependent action.
  const fetched = await Promise.allSettled([
    fetchJobDescriptionObservations(id), fetchMatchReportHistory(id), fetchLatestJobRequirements(id),
    fetchJobMatchInputReadiness(id), fetchJobEligibility(id),
  ] as const);
  function read<T>(result: PromiseSettledResult<T>) {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  }
  let descriptions = null;
  try {
    const result = read(fetched[0]);
    if (result.jobId === id && Array.isArray(result.items)) descriptions = result;
  } catch { /* A failed history read must not hide the current job. */ }
  let history = null;
  let historyError = "";
  try {
    history = read(fetched[1]);
  } catch {
    historyError = "暂时无法读取保存的匹配结果，请刷新重试；这不表示历史结果已丢失。";
  }
  const savedResult = reportId
    ? history?.items.find((item) => item.reportId === reportId) ?? null
    : history?.items[0] ?? null;
  const selectedReportMissing = Boolean(reportId && history && !savedResult);
  let extraction = null;
  let releaseReadiness = null;
  let careerReadiness: CareerContextReleaseReadiness | null = null;
  let eligibility = null;
  let requirementError = "";
  let releaseReadinessError = "";
  let eligibilityError = "";
  try {
    extraction = read(fetched[2]);
  } catch (caught) {
    requirementError =
      caught instanceof BackendApiError
        ? userFacingErrorCode(caught.code, "暂时无法读取岗位要求分析结果，请稍后重试。")
        : "暂时无法读取岗位要求分析结果，请稍后重试。";
  }
  let reportSources;
  if (savedResult && !publicDemoEnabled()) {
    const {report} = savedResult;
    const [sourceExtraction, sourceProfile] = await Promise.allSettled([
      extraction?.extractionId === report.extractionId ? extraction :
        fetchJobRequirementExtraction(id, report.extractionId),
      report.requirementResults.some(item => item.evidenceIds.length > 0)
        ? fetchCurrentProfile() : null,
    ] as const);
    reportSources = matchReportSourceReferences(report,
      sourceExtraction.status === "fulfilled" ? sourceExtraction.value : null,
      sourceProfile.status === "fulfilled" ? sourceProfile.value : null);
  }
  try {
    const inputReadiness = read(fetched[3]);
    if (!validImportMatchInputs(id, inputReadiness)) {
      throw new Error("invalid match input readiness");
    }
    releaseReadiness = inputReadiness.jobRequirements;
    careerReadiness = inputReadiness.careerContext;
  } catch (caught) {
    releaseReadinessError =
      caught instanceof BackendApiError
        ? userFacingErrorCode(caught.code, "暂时无法检查岗位匹配准备状态，请稍后重试。")
        : "暂时无法检查岗位匹配准备状态，请稍后重试。";
  }
  try {
    eligibility = read(fetched[4]);
  } catch (caught) {
    if (!(caught instanceof BackendApiError && caught.code === "eligibility_inputs_not_ready")) {
      eligibilityError =
        caught instanceof BackendApiError
          ? userFacingErrorCode(caught.code, "暂时无法判断这个岗位与你的职业背景是否匹配。")
          : "暂时无法判断这个岗位与你的职业背景是否匹配。";
    }
  }
  const groupedEligibility = eligibility
    ? groupEligibilityRequirements(eligibility.requirements)
    : null;
  const requirementBlockerCodes = new Set(
    releaseReadiness?.blockers.map((item) => item.code) ?? [],
  );
  const requirementExtractionMissing = requirementBlockerCodes.has(
    "requirement_extraction_missing",
  );
  const descriptionIssue = jobDescriptionIssue(job.description, job);
  const hasEnoughDescription = descriptionIssue === null;
  const localProduct = process.env.JOBLENS_LOCAL_PRODUCT === "1";
  const showFactReview = !publicDemoEnabled() && (localProduct || isPrivateWorkspaceBuild());
  // The public backend does not permit availability mutations, even in a sample session.
  const canChangeAvailability = !publicDemoEnabled();
  const canEditDescription = job.source === "manual" && !publicDemoEnabled();
  const descriptionRevision = canEditDescription ? createHash("sha256").update(job.description ?? "").digest("hex") : null;
  const descriptionHelp = descriptionIssue && canEditDescription
    ? "请先用上方「补充或更正岗位描述」粘贴完整原文。" : descriptionIssue;
  const acceptedBaselineMissing = requirementBlockerCodes.has(
    "accepted_baseline_missing",
  );
  const canConfirmRequirements = !!(extraction?.factsDigest && releaseReadiness
    && extraction.extractionId === releaseReadiness.extractionId
    && extraction.factsDigest === releaseReadiness.requirementFactsDigest
    && !job.userMarkedInactive
    && releaseReadiness.blockers.every(blocker => ["accepted_baseline_missing", "extraction_cohort_mismatch"].includes(blocker.code)));
  const matchDisabledReason = job.userMarkedInactive
    ? "你已标记此岗位失效；如需再次分析，请先恢复为待核实。"
    : job.userMarkedInactive !== false
      ? "暂时无法确认岗位标记，请刷新页面或检查服务版本。"
    : requirementExtractionMissing
      ? descriptionHelp ?? "请先完成上方的岗位要求分析，再检查匹配准备情况。"
      : canConfirmRequirements && !releaseReadiness?.userConfirmationId
        ? "请先对照原文核对上方全部岗位要求，再确认这一版用于匹配。"
      : acceptedBaselineMissing
        ? "岗位要求尚未核对或未满足输入检查，请先处理上方的岗位准备项。"
      : "当前职业背景或岗位要求仍未通过匹配输入检查，请先核对资料或处理上方岗位准备项。";

  const personal = personalProduct();
  return (
    <>
      <div className="actions" style={{marginBottom: 18}}>
        <Link className="button-ghost" href={catalogPath ? `${catalogPath}#${jobCatalogRowId(id)}` : "/jobs"}>← 返回我的岗位</Link>
        {gapIds.length > 0 && <Link className="button-ghost" href={gapScopeHref(gapIds)}>← 返回原目标岗位差距</Link>}
        {retainedScope && <Link className="button-ghost" href={agentScopeHref(retainedScope)}>← 返回所选岗位分析</Link>}
        {validThreadReference(returnThreadId) && <Link className="button-ghost" href={runHref(returnThreadId)}>← 返回本次分析</Link>}
        <Link className="button-ghost" href={`/jobs/${encodeURIComponent(job.id)}/prepare`}>
          查看准备依据
        </Link>
      </div>
      <section className="detail-grid jl-job-detail">
        <article className="detail-card">
          <header className="detail-header">
            <div>
              <p className="eyebrow">岗位详情</p>
              <h1>{job.title}</h1>
              <p className="company">{job.company}</p>
            </div>
            <span className="salary">{formatSalary(job.salaryMinK, job.salaryMaxK)}</span>
          </header>

          <div className="tags">
            {job.area ? <span className="tag">{job.area}</span> : null}
            {showFactReview && job.remoteStatus === "confirmed"
              ? <span className="status-pill status-confirmed">采集时有远程线索</span>
              : <RemoteStatusPill status={job.remoteStatus} />}
            {!showFactReview && job.remoteConfidence === "high" ? <span className="tag">远程信息较明确</span> : null}
          </div>

          <nav className="jl-inline jl-job-outline" aria-label="岗位详情目录">
            <a href="#job-description">岗位原文</a>
            {showFactReview && <a href="#job-fact-review">投递前核对</a>}
            <a href="#job-requirements">岗位要求</a>
            <a href="#job-match">匹配依据</a>
          </nav>

          {personal && <section id="job-requirements" className="detail-section">
            <h2 id="job-match">AI 岗位分析</h2>
            <PersonalAnalysis key={job.id} id={job.id}
              localRequirementGateway={localRequirementGatewayEnabled(personal)}/>
          </section>}
          <section className="detail-section" id="job-description" tabIndex={-1}>
            <p className="eyebrow">第 1 步</p>
            <h2>岗位原文</h2>
            <p className="description">{job.description || "该来源暂未提供完整岗位描述。"}</p>
            {descriptionRevision && <JobDescriptionEditor jobId={job.id}
              description={job.description ?? ""} revision={descriptionRevision} saved={savedRevision === descriptionRevision} />}
            <JobDescriptionObservationsView history={descriptions} />
          </section>

          {showFactReview && <JobFactReviewPanel jobId={job.id} sourceUrl={job.sourceUrl} />}

          {job.skills.length > 0 && <section className="detail-section">
            <h2>技能标签</h2>
            <div className="tags">
              {job.skills.length > 0
                ? job.skills.map((skill) => <span className="tag" key={skill}>{skill}</span>)
                : <span className="tag">尚未提取技能</span>}
            </div>
          </section>}

          <details open={!personal || !!reportId}>
          <summary>规则核查与历史报告</summary>
          <section className="detail-section requirement-section" id={personal ? undefined : "job-requirements"} tabIndex={-1}>
            <div className="section-title-row">
              <div>
                <p className="eyebrow">第 2 步</p>
                <h2>分析并核对岗位要求</h2>
                <p className="lede requirement-lede">
                  系统会先把原始岗位描述整理成可核对的学历、经验、技能和职责。符合当前匹配规则的结果才会用于后续匹配。
                </p>
              </div>
              {!personal && <JobRequirementExtractButton key={job.id}
                detailHref={reportId ? reportHref(reportId) : detailHref}
                localProduct={localProduct}
                disabled={job.userMarkedInactive || !hasEnoughDescription}
                disabledReason={job.userMarkedInactive ? "你已标记此岗位失效；请先恢复为待核实，再分析岗位要求。" : descriptionHelp ?? undefined}
                hasExisting={extraction !== null}
                jobId={job.id}
              />}
            </div>

            {requirementError ? <p className="inline-error">{requirementError}</p> : null}
            {requirementExtractionError ? (
              <p className="inline-error">
                {userFacingErrorCode(
                  requirementExtractionError,
                  "岗位要求分析失败，请稍后重试。",
                )}
              </p>
            ) : null}
            {releaseReadinessError ? (
              <p className="inline-error">岗位匹配准备状态暂时不可用：{releaseReadinessError}</p>
            ) : null}
            {releaseReadiness && (extraction || releaseReadiness.blockers.some(blocker =>
              !["requirement_extraction_missing", "accepted_baseline_missing"].includes(blocker.code))) ? (
              <div className={`review-result ${releaseReadiness.releaseEligible ? "review-accepted" : "review-pending"}`}>
                <strong>{requirementReleaseLabel(releaseReadiness)}</strong>
                {releaseReadiness.releaseEligible ? (
                  <p>
                    这版岗位要求已可以和你确认的经历一起用于匹配。
                  </p>
                ) : (
                  <>
                    <p>
                      还有 {releaseReadiness.blockers.length} 项准备工作未完成。完成后，系统才会把这份岗位要求用于匹配，避免因为未校验的数据给出误导性的推荐。
                    </p>
                    <div className="readiness-blocker-list">
                      {releaseReadiness.blockers.map((blocker, index) => {
                        const copy = (canConfirmRequirements || !extraction) && ["accepted_baseline_missing", "extraction_cohort_mismatch"].includes(blocker.code)
                          ? {title: extraction ? "请核对当前岗位要求" : "先提取，再核对当前岗位要求", description: "请对照岗位原文检查每条要求，再确认是否用这版和你的经历做比较。"}
                          : requirementReleaseBlockerCopy(blocker.code, job.description);
                        return (
                          <div className="readiness-blocker-item" key={`${copy.title}-${index}`}>
                            <strong>{copy.title}</strong>
                            <p>{copy.description}</p>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            ) : null}
            {extraction ? (
              <>
                <div className="requirement-run-meta">
                  <span>分析时间：{formatDateTime(extraction.createdAt)}</span>
                </div>
                {extraction.provider === "fixture" ? (
                  <p className="notice">
                    这些要求来自离线演示，未调用在线模型。请先对照原文核对，再决定是否用它们做本岗位的匹配。
                  </p>
                ) : null}
                <JobRequirementReviewList requirements={extraction.requirements} />
              </>
            ) : !requirementError && !job.userMarkedInactive ? (
              <p className="notice">
                {!hasEnoughDescription ? descriptionHelp : localProduct
                  ? "这个岗位还没有可核对的要求。先查看上方的模型调用范围，再决定是否授权一次提取。"
                  : "这个岗位还没有做要求分析。点击上方“分析岗位要求”后，系统会整理岗位描述中的学历、经验、技能和职责。"}
              </p>
            ) : null}
            {!personal && canConfirmRequirements && extraction?.factsDigest && releaseReadiness ? (
                <JobRequirementConfirmation key={extraction.factsDigest}
                  jobId={job.id} detailHref={detailHref} extractionId={extraction.extractionId} inputHash={extraction.inputHash}
                  factsDigest={extraction.factsDigest} confirmed={!!releaseReadiness.userConfirmationId} />
              ) : null}
            {acceptedBaselineMissing && !publicDemoEnabled() && <details className="muted-copy jl-job-maintenance">
              <summary>查看维护诊断（非求职步骤）</summary>
              <p>这里显示模型整体质量检查的状态，不是让你审核模型。需要排查时由维护者查看。</p>
              <Link href="/evals/requirements/manual">岗位要求人工验收记录</Link>
            </details>}
          </section>
          <section className="detail-section eligibility-section" id={personal ? undefined : "job-match"} tabIndex={-1}>
            <div className="section-title-row">
              <div>
                <p className="eyebrow">第 3 步 · 结合我的职业背景</p>
                <h2>这个岗位适合我吗？</h2>
                <p className="lede requirement-lede">
                  对照已确认的资料，检查任职条件，并了解经历与岗位职责的相关性。不使用模糊的百分制匹配分数。
                </p>
              </div>
            </div>

            {historyError ? <p className="inline-error">{historyError}</p> : null}
            {selectedReportMissing ? <p className="inline-error">找不到指定结果，或它不属于此岗位。未自动替换为其他结果。<Link href={detailHref}>查看此岗位最新保存结果</Link></p> : null}
            {history && history.items.length > 0 ? (
              <details>
                <summary>查看保存的匹配历史（{history.count} 份）</summary>
                <PagedRecords label="匹配报告历史" limit={10} items={history.items.map(item => (
                  <Link key={item.reportId} href={reportHref(item.reportId)}>
                    {formatDateTime(item.createdAt)} · {item.isCurrent ? "当前" : "历史"}
                    {savedResult?.reportId === item.reportId ? " · 正在查看" : ""}
                  </Link>
                ))} />
              </details>
            ) : null}
            {savedResult && history && (() => {
              const index = history.items.findIndex(item => item.reportId === savedResult.reportId);
              const previous = index >= 0 ? history.items[index + 1] : undefined;
              return previous ? <JobReportComparison previous={previous} current={savedResult} /> : null;
            })()}
            {careerReadiness && !careerReadiness.releaseEligible ? <section className="notice" aria-label="个人匹配输入准备">
              <h3>下一步：确认职业资料和求职偏好</h3>
              <p>仍可查看岗位。确认资料和求职偏好后，系统才能用你保存的事实给出个人建议。</p>
              <ul>{careerReadiness.blockers.map(blocker => <li key={blocker.code}>
                {careerContextReleaseBlockerCopy(blocker.code)?.title ?? "请核对职业资料和偏好"}
              </li>)}</ul>
              <Link className="button" href={profileWithAgentScope(id, retainedScope ?? [id])}>确认资料和偏好，返回这个岗位</Link>
            </section> : null}
            <JobMatchReportPanel historyOnly={personal}
              key={`${job.id}:${savedResult?.reportId ?? "no-saved-result"}:${savedResult?.isCurrent ?? false}`}
              savedResult={savedResult}
              disabledReason={matchDisabledReason}
              enabled={eligibility !== null && job.userMarkedInactive === false}
              jobId={job.id}
              sources={reportSources}
              visibleExtractionId={extraction?.extractionId}
              returnHref={detailHref}
              profileHref={profileWithAgentScope(id, retainedScope ?? [id])}
              compareHref={agentScopeHref(retainedScope ?? [id])}
              compareLabel={retainedScope && retainedScope.length > 1 ? "返回比较这批岗位" : "比较岗位并准备"}
            />

            {eligibilityError ? <p className="inline-error">{eligibilityError}</p> : null}
            {eligibility && groupedEligibility ? (
              <div className={`eligibility-summary eligibility-${eligibility.eligibility}`}>
                <div className="eligibility-summary-header">
                  <div>
                    <span className="review-label">当前判断</span>
                    <h3>{eligibilityLabels[eligibility.eligibility]}</h3>
                    <p>{eligibilityDescriptions[eligibility.eligibility]}</p>
                  </div>
                  <div className="eligibility-counts" aria-label="岗位要求判断统计">
                    <span>岗位要求：</span>
                    <span><strong>{eligibility.matchedCount}</strong> 已匹配</span>
                    <span><strong>{eligibility.conditionalCount}</strong> 待确认</span>
                    <span><strong>{eligibility.missingCount}</strong> 明确不满足</span>
                  </div>
                </div>

                <PreferenceCheckList checks={eligibility.preferenceChecks ?? []} version={eligibility.searchIntentVersion} />
                <p className="notice">
                  缺少技能、学历或专项年限证据只表示待核实，不代表你不具备这些条件，也不代表已经满足。
                <Link href={profileWithAgentScope(id, retainedScope ?? [id])}>补充或确认职业资料</Link>
                </p>
                <div className="eligibility-groups">
                  {(["missing", "conditional", "matched"] as const).map((status) => {
                    const items = groupedEligibility[status];
                    if (items.length === 0) return null;
                    return (
                      <section className="eligibility-group" key={status}>
                        <div className="eligibility-group-heading">
                          <h3>{requirementFitLabels[status]}</h3>
                          <Badge tone={status === "conditional" ? "warning" : status === "matched" ? "success" : "danger"}>{items.length} 项</Badge>
                        </div>
                        <div className="eligibility-result-list">
                          {items.map((item) => (
                            <article className={`eligibility-result-card fit-${status}`} key={item.requirementIndex}>
                              <div className="tags">
                                {item.type !== "responsibility" ? (
                                  <span className={`tag importance-${item.importance}`}>
                                    {requirementImportanceLabel(item.importance)}
                                  </span>
                                ) : null}
                                <span className="tag">{requirementTypeLabel(item.type)}</span>
                                {item.normalizedCapability ? (
                                  <span className="tag">{requirementCapabilityLabel(item.normalizedCapability)}</span>
                                ) : null}
                              </div>
                              <strong>{item.originalText}</strong>
                              <p>{item.reason}</p>
                              {item.evidenceIds.length > 0 ? (
                                <small className="muted-copy">
                                  有 {item.evidenceIds.length} 条已确认经历作为依据
                                </small>
                              ) : null}
                              {item.profileFactRefs.includes("yearsOfExperience") ? (
                                <small className="muted-copy">依据包含你已确认的总工作年限</small>
                              ) : null}
                            </article>
                          ))}
                        </div>
                      </section>
                    );
                  })}
                </div>
              </div>
            ) : !eligibilityError && (!careerReadiness || careerReadiness.releaseEligible) ? (
              <div className="review-result review-pending">
                <strong>匹配判断还没有开始</strong>
                <p>{matchDisabledReason}</p>
              </div>
            ) : null}
          </section>
          </details>

        </article>

        <aside className="detail-card">
          <h2>岗位信息</h2>
          <div className="meta-list">
            <div><span className="meta-label">经验</span><strong>{job.experience || "未说明"}</strong></div>
            <div><span className="meta-label">学历</span><strong>{job.education || "未说明"}</strong></div>
            <div><span className="meta-label">来源</span><strong>{jobSourceLabels(job.source).source}</strong></div>
            <div><span className="meta-label">{jobSourceLabels(job.source).recordedAt}</span><strong>{formatDateTime(job.collectedAt)}</strong></div>
            {job.source !== "manual" ? <div><span className="meta-label">该来源记录时间</span><strong>{formatDateTime(job.lastSeenAt ?? null)}</strong></div> : null}
          </div>
          <p className="muted-copy">{job.source === "manual" ? "此内容由用户手动粘贴，保存时间不代表岗位发布时间或仍在招聘，请自行核实岗位有效性。" : "该时间来自来源记录，缺失时可能使用报告时间或系统记录时间；不代表岗位仍在招聘，请打开原始岗位核实。"}</p>
          {canChangeAvailability && <div id="job-consideration" tabIndex={-1}>
            <JobAvailabilityControl jobId={job.id} inactive={job.userMarkedInactive} revision={job.availabilityRevision} />
          </div>}
          <div className="actions" style={{marginTop: 24}}>
            {job.sourceUrl ? <a className="button" href={job.sourceUrl} target="_blank" rel="noreferrer">
              打开原始岗位 ↗
            </a> : <p className="muted-copy">未提供原始岗位链接。</p>}
          </div>
        </aside>
      </section>
    </>
  );
}
