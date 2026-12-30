export type Stage = "requirement" | "semantic" | "preparation";
type ProfileReceipt = {kind: string; status: string; actionId: string; connectionVersion: number};
export type PersonalSession = {
  connected: boolean;
  version: number;
  recentCalls: ProfileReceipt[];
  connection?: {model: string; baseUrl: string} | null;
};

export function recoverableDraft(session: PersonalSession) {
  if (!session.connected) return null;
  const last = [...session.recentCalls].reverse().find(
    (call) => call.kind === "profile" && call.connectionVersion === session.version,
  );
  return last?.status === "completed" ? last.actionId : null;
}

export function unchangedSuggestion(original: string | undefined, suggestion: string) {
  const normalize = (value: string) => value.normalize("NFKC").replace(/\s/gu, "").replace(/[。.]+$/u, "");
  return !!original && normalize(original) === normalize(suggestion);
}

export type Receipt = {
  actionId: string;
  status: string;
  attempts: number;
  responseStatus: number | null;
  inputTokens?: number;
  outputTokens?: number;
  errorCode?: string;
  model: string;
  gatewayReason?: string | null;
  retryAfterSeconds?: number | null;
  gatewayAttempts?: number | null;
};
export type Plan = {
  available?: boolean;
  model: string;
  planDigest: string;
  maxOutputTokens: number;
  blockerCode?: string;
  latestRequest?: Receipt | null;
  requirements?: (string | {requirementText: string; candidates: {summary: string}[]})[];
  evidence?: string[];
};
export type Material = Receipt & {
  reportId: string;
  createdAt: string;
  result: {
    resume: {requirementId: string; evidenceId: string; advice: string; suggestion: string}[];
    interview: {requirementId: string; question: string; focus: string; outline: string; evidenceIds: string[]}[];
    checklist: {requirementId: string; task: string}[];
  };
};
export type Review = {
  jobId: string;
  title: string;
  description: string;
  confirmed: boolean;
  review: null | {requirements: string[]; extractionId: string; factsDigest: string; inputHash: string};
  match: null | {
    reportId: string;
    model: string;
    recommendation: string;
    preferences: {status: string; reason: string}[];
    items: {
      requirementId: string;
      verdict: string;
      text: string;
      reason: string;
      evidence: string[];
      evidenceIds: string[];
      importance: "must_have" | "preferred" | "bonus";
      ruleStatus: "missing" | "matched" | "conditional";
    }[];
  };
  materials: Material[];
  latestRequest: Receipt | null;
  preparationPlan: Plan | null;
};

export function nextStage(row: Review): Stage | "confirm" | "done" {
  if (!row.review) return "requirement";
  if (!row.confirmed) return "confirm";
  if (!row.match) return "semantic";
  const reportId = row.match.reportId;
  return row.materials.some((item) => item.reportId === reportId) ? "done" : "preparation";
}

export function localRequirementGatewayEnabled(
  personal: boolean,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return personal && env.JOBLENS_LOCAL_PRODUCT === "1" && env.JOBLENS_LOCAL_REQUIREMENT_GATEWAY === "1";
}

export function shouldStopBatch(record: Pick<Receipt, "responseStatus" | "gatewayReason">): boolean {
  return (
    (record.responseStatus !== null && [401, 402, 403, 408, 429, 503].includes(record.responseStatus)) ||
    (record.responseStatus === 502 && record.gatewayReason === "upstream_timeout") ||
    record.gatewayReason === "circuit_open"
  );
}

function retryHint(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 0 || seconds > 86400) return "";
  return `建议最早 ${seconds} 秒后再试，不会自动重发。`;
}

export function callFailure(item: Receipt): string {
  if (item.status === "running" || item.status === "uncertain")
    return "结果还未确认，可能已产生费用。请查询原请求，不要重复发送。";
  const reason = typeof item.gatewayReason === "string" ? item.gatewayReason : null;
  const zeroDispatchNote = item.gatewayAttempts === 0 ? "网关已确认未调用模型，未产生预扣。" : "";
  const hasPositiveDispatch =
    typeof item.gatewayAttempts === "number" && Number.isInteger(item.gatewayAttempts) && item.gatewayAttempts > 0;
  const waitNote = retryHint(item.retryAfterSeconds);
  const appendNotes = (base: string) => [base, zeroDispatchNote, waitNote].filter(Boolean).join("");
  if (item.responseStatus === 408 || (item.responseStatus === 502 && reason === "upstream_timeout"))
    return "请求超时，请先核对原回执和积分流水，不要重复发送。";
  if (item.responseStatus === 429) {
    switch (reason) {
      case "global":
        return appendNotes("网关全站请求过于频繁，请稍后再试。");
      case "ip":
        return appendNotes("当前来源请求过于频繁，请稍后再试。");
      case "rpm":
        return appendNotes("当前密钥请求过于频繁（分钟限流），请稍后再试。");
      case "daily_quota":
        return appendNotes("今日上游额度已用尽，将于下一个 UTC 日恢复，请勿短间隔重试。");
      case "concurrency":
        return appendNotes("网关当前繁忙（并发名额已满），请稍后再试。");
      case "queue_full":
        return appendNotes("网关等待队列已满，请稍后再试。");
      case "queue_timeout":
        return appendNotes("网关排队等待超时，请稍后再试。");
      default:
        return appendNotes("模型限流或额度不足，请核对模型账户。");
    }
  }
  if (item.responseStatus === 402) {
    if (reason === "insufficient_credits")
      return appendNotes("网关积分不足（与模型供应商账户余额不同），请核对网关积分。");
    return appendNotes("余额不足或计费不可用，请检查模型账户。");
  }
  if (item.responseStatus === 503) {
    if (reason === "circuit_open") {
      if (item.gatewayAttempts === 0)
        return ["指定模型暂不可用（熔断保护已开启），请稍后重新授权。", "网关已确认未调用模型，未产生预扣。", waitNote]
          .filter(Boolean)
          .join("");
      if (hasPositiveDispatch)
        return ["指定模型暂不可用（熔断保护已开启），网关记录已有派发尝试，请核对原回执及流水，不要盲目重试。", waitNote]
          .filter(Boolean)
          .join("");
      return ["指定模型暂不可用（熔断保护已开启），无法确认是否已派发，请先查询原回执，不要盲目重试。", waitNote]
        .filter(Boolean)
        .join("");
    }
    if (item.gatewayAttempts === 0)
      return ["服务暂不可用，请稍后再试。", "网关已确认未调用模型。若曾进入预扣，退款结果请以流水为准。", waitNote]
        .filter(Boolean)
        .join("");
    if (hasPositiveDispatch)
      return ["服务暂不可用，网关记录已有派发尝试，请核对原回执及流水，不要盲目重试。", waitNote]
        .filter(Boolean)
        .join("");
    return ["服务暂不可用，无法确认是否已派发，请先查询原回执，不要盲目重试。", waitNote]
      .filter(Boolean)
      .join("");
  }
  if (item.responseStatus === 401 || item.responseStatus === 403)
    return "密钥无效或无权使用此模型，请到账号设置重新配置。";
  if (item.responseStatus === 400 || item.responseStatus === 404 || item.responseStatus === 422)
    return "模型或协议不兼容，请在账号设置核对服务地址、模型名称和请求协议。";
  if (item.errorCode === "facts_changed" || item.errorCode === "match_facts_changed")
    return "资料已改变，旧的结果未保存。";
  if (item.errorCode === "semantic_output_not_grounded")
    return "模型返回的匹配判断或经历引用未通过核对，未保存新报告。此次请求可能已计费，没有自动重试。请核对岗位要求和经历后再决定是否重新分析。";
  return "没有得到有依据的有效结果，请核对原始资料及模型的结构化输出能力。没有自动重试。";
}
export const recommendation: Record<string, string> = {
  strong: "优先投递",
  good: "值得投递",
  stretch: "值得尝试",
  low: "需要补充信息",
  blocked: "存在明确冲突，暂不建议",
};
export const MAX_BATCH = 5;

export function priority(match: NonNullable<Review["match"]>) {
  const conflict = match.preferences.find((p) => p.status === "missing");
  if (conflict) return "先核对求职条件：" + conflict.reason;
  const gap = match.items.find((item) => item.ruleStatus === "missing");
  if (gap) return "先核对明确差距：" + gap.text;
  const pending = match.items.filter((item) => item.verdict !== "matched");
  const first = pending.find((item) => item.importance === "must_have") ?? pending[0];
  if (first) return "优先补充能说明这项要求的真实经历：" + first.text;
  const strength = match.items.find((item) => item.evidence.length);
  return strength ? "优先向招聘方展示这项优势：" + strength.text : "先确认可引用的真实经历。";
}
