export const JOB_FACT_CHECKS = {
  hiring: {
    title: "岗位是否仍在招",
    guidance: "看原页明确的「招聘中」或「职位已关闭」。能打开页面、有沟通按钮，或近期采集过，都不能单独证明在招。",
    options: {unknown: "待核实", open: "原页显示招聘中", closed: "原页显示已关闭"},
  },
  employer: {
    title: "实际签约主体",
    guidance: "招聘账号、发布公司、项目客户和实际签劳动合同的公司可能不同。以书面材料明确注明的签约公司全称为准。",
    options: {unknown: "待核实", publisher: "仅有发布方线索", written: "已人工核对书面签约主体"},
  },
  remote: {
    title: "长期远程条件",
    guidance: "「远程」标签或远程面试不说明长期办公安排。还需核对是否长期有效、办公地点限制、到岗频率和试用期例外。",
    options: {unknown: "待核实", advertised: "仅有远程线索，长期条件待核实", written: "已人工核对书面长期远程条件", onsite: "来源明确要求现场办公"},
  },
} as const;

export type JobFactKind = keyof typeof JOB_FACT_CHECKS;
export const WRITTEN_FACT_SOURCES: Readonly<Record<string, string>> = {
  offer: "录用通知", contract: "劳动合同或草案", recruiter: "招聘方书面答复",
};
type JobFactReview = {outcome: string; excerpt: string; observedAt: string; writtenSource?: string};
export const MAX_FACT_EXCERPT = 400;

export function jobFactStorageKey(jobId: string, sourceUrl: string, kind: JobFactKind) {
  return `joblens:job-facts:v1:${JSON.stringify([jobId, sourceUrl, kind])}`;
}

export function jobFactOutcomeLabel(kind: JobFactKind, outcome: string): string {
  const options: Readonly<Record<string, string>> = JOB_FACT_CHECKS[kind].options;
  return Object.hasOwn(options, outcome) ? options[outcome] : options.unknown;
}

export function makeJobFactReview(kind: JobFactKind, outcome: string, excerpt: string, now = new Date(), writtenSource = ""): JobFactReview | null {
  const quote = excerpt.trim();
  if (!Object.hasOwn(JOB_FACT_CHECKS[kind].options, outcome) ||
      (outcome !== "unknown" && !quote) || quote.length > MAX_FACT_EXCERPT) return null;
  if (kind === "hiring" && outcome !== "unknown") {
    // A user may prefix the status with its source, but a page title, a
    // contact button or negated prose must never serve as the status itself.
    const status = quote.split(/[｜|：:]/u).at(-1)?.trim().replace(/[。！!]$/u, "");
    const allowed = outcome === "open" ? ["招聘中", "正在招聘"]
      : ["职位已关闭", "职位已下架", "已停止招聘", "招聘已结束"];
    if (!status || !allowed.includes(status)) return null;
  }
  if (outcome === "written") {
    if (!Object.hasOwn(WRITTEN_FACT_SOURCES, writtenSource)) return null;
    // Fail closed on known weak cues. The user, not these text checks,
    // confirms what the written terms actually say about this job.
    if (kind === "employer" && !/(?:劳动合同|雇佣合同|签约(?:方|主体|公司|单位|为)|签订.{0,8}合同|用人单位|雇主|合同甲方)/u.test(quote)) return null;
    if (kind === "remote" &&
        (!/(?:远程|居家)(?:办公|工作)/u.test(quote) ||
         !/(?:长期|不限期限|无固定期限|试用期(?:结束)?后|转正后|合同有效期|合同期(?:间|内)|永久)/u.test(quote) ||
         /(?:不允许|不可|不得|禁止|不能|不支持)(?:长期)?(?:远程|居家)(?:办公|工作)/u.test(quote) ||
         /(?:远程|居家)(?:办公|工作)\s*(?:仅限|只限)\s*试用期|(?:转正后|试用期(?:结束)?后)\s*(?:需|须|必须|要求)\s*(?:现场|驻场)(?:办公|工作)/u.test(quote))) return null;
    return {outcome, excerpt: quote, observedAt: now.toISOString(), writtenSource};
  }
  return {outcome, excerpt: quote, observedAt: now.toISOString()};
}

export function readJobFactReview(kind: JobFactKind, raw: string | null): JobFactReview | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.outcome !== "string" || typeof value.excerpt !== "string" ||
        typeof value.observedAt !== "string") return null;
    const observedAt = new Date(value.observedAt);
    if (!Number.isFinite(observedAt.getTime())) return null;
    const review = makeJobFactReview(kind, value.outcome, value.excerpt, observedAt,
      typeof value.writtenSource === "string" ? value.writtenSource : "");
    // Older written entries did not require a source. Preserve the quote without endorsing the outcome.
    return review ?? (value.outcome === "written" && kind !== "hiring"
      ? makeJobFactReview(kind, "unknown", value.excerpt, observedAt) : null);
  } catch { return null; }
}

export function hiringObservationNeedsRecheck(review: JobFactReview, now = Date.now()) {
  const age = now - Date.parse(review.observedAt);
  return age < 0 || age >= 48 * 60 * 60 * 1000;
}
