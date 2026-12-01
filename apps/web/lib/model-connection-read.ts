export type ModelConnectionConfig = {
  enableThinking?: boolean | null;
  name: string;
  baseUrl: string;
  model: string;
  apiStyle: string;
  profileModel?: string;
  requirementModel?: string;
  semanticModel?: string;
};
export type ModelConnectionStatus = {
  recentCalls: {actionId: string; kind: string; status: string; model: string; attempts: number; inputTokens: number | null; outputTokens: number | null}[];
  connected: boolean;
  version: number;
  connection: ModelConnectionConfig | null;
  seed: string;
};

export type ModelConnectionTestReceipt = {
  status: string;
  attempts: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  responseStatus?: number | null;
  errorCode?: string | null;
};

export function describeModelConnectionTest(receipt: ModelConnectionTestReceipt): string {
  const {status, attempts, inputTokens, outputTokens, responseStatus, errorCode} = receipt;
  const outcome = status === "completed" ? "已完成" : status === "failed" ? "未成功" : "结果未确认";
  const usage = `测试${outcome} · 请求 ${attempts} 次 · 输入 ${inputTokens ?? "未知"} / 输出 ${outputTokens ?? "未知"} 个模型计量单位。`;
  if (status === "completed") return usage + "连接可用；这不代表岗位分析的效果。";
  if (status !== "failed") return usage + "尚未确认服务商的处理结果或是否计费。请查看原请求，不会自动重新发送。";
  if (errorCode === "provider_destination_rejected") return usage + "服务地址未通过安全检查，请求尚未发给模型服务。请核对服务商提供的地址。";

  const http = typeof responseStatus === "number" && Number.isInteger(responseStatus) && responseStatus >= 100 && responseStatus <= 599
    ? `模型服务返回 HTTP ${responseStatus}。` : "";
  let next: string;
  switch (errorCode) {
    case "provider_auth_failed": next = "服务商未通过密钥验证。请核对密钥是否有效，以及服务地址是否对应。"; break;
    case "provider_forbidden": next = "服务商拒绝本次访问。请核对密钥所属地区和业务空间、模型调用权限及服务商的访问限制。"; break;
    case "provider_payment_required": next = "服务商要求付费。请在服务商控制台核对账户余额与计费状态。"; break;
    case "provider_rate_limited": next = "服务商限制了本次请求。请核对请求频率及可用额度。"; break;
    case "provider_model_or_endpoint_missing": next = "服务商未找到对应的模型或接口。请核对模型名、服务地址和接口类型。"; break;
    default: next = "未取得可用的测试结果。请查看原请求并核对服务商配置。";
  }
  return usage + http + next + "未自动重试。";
}

type ReadResult = {kind: "ready"; status: ModelConnectionStatus | null} | {kind: "unavailable"};
type Attempt = ReadResult | {kind: "retry"};
const unavailable = {kind: "unavailable"} as const;
const retry = {kind: "retry"} as const;

function isStatus(value: unknown): value is ModelConnectionStatus {
  const status = value as Partial<ModelConnectionStatus> | null;
  return !!status && typeof status.connected === "boolean" && Number.isInteger(status.version)
    && (status.seed === "blank" || status.seed === "sample") && Array.isArray(status.recentCalls)
    && (status.connected ? !!status.connection && typeof status.connection === "object" : status.connection === null);
}

async function readOnce(signal: AbortSignal, fetchStatus: typeof fetch): Promise<Attempt> {
  let response: Response;
  try {
    response = await fetchStatus("/api/byok/model-connection", {
      method: "GET",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(55_000)]),
    });
  } catch {
    return retry;
  }
  if ([502, 503, 504].includes(response.status)) return retry;

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    // Render can return an HTML startup page instead of the API response.
    return response.ok ? retry : unavailable;
  }
  if (response.ok) return isStatus(data) ? {kind: "ready", status: data} : unavailable;

  const code = (data as {error?: {code?: string}} | null)?.error?.code;
  if ((response.status === 410 && code === "demo_session_expired") ||
      (response.status === 403 && (code === "byok_required" || code === "demo_route_disabled"))) {
    return {kind: "ready", status: null};
  }
  return unavailable;
}

function waitForRetry(signal: AbortSignal, delayMs: number): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(finish, delayMs);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish, {once: true});
  });
}

/** Only read access can be retried. Each check ends after at most two attempts. */
export async function readModelConnection(
  signal: AbortSignal, fetchStatus = fetch, retryDelayMs = 2_000,
): Promise<ReadResult> {
  if (signal.aborted) return unavailable;
  const first = await readOnce(signal, fetchStatus);
  if (signal.aborted) return unavailable;
  if (first.kind !== "retry") return first;

  await waitForRetry(signal, retryDelayMs);
  if (signal.aborted) return unavailable;
  const second = await readOnce(signal, fetchStatus);
  return signal.aborted || second.kind === "retry" ? unavailable : second;
}
