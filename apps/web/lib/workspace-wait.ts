export type WorkspaceWaitResult = "ready" | "session" | "forbidden" | "timeout" | "cancelled";

/** Poll only the read-only probe; injectable time keeps wake-up behavior testable. */
export async function waitForWorkspace(options: {
  probe: (timeout: number) => Promise<number>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  cancelled: () => boolean;
}): Promise<WorkspaceWaitResult> {
  const deadline = options.now() + 90000;
  while (!options.cancelled() && options.now() < deadline) {
    let status = 503;
    try { status = await options.probe(Math.min(10000, deadline - options.now())); } catch { /* Retry reads only. */ }
    if (options.cancelled()) return "cancelled";
    if (status === 204) return "ready";
    if (status === 401) return "session";
    if (status === 403) return "forbidden";
    const remaining = deadline - options.now();
    if (remaining > 0) await options.sleep(Math.min(3000, remaining));
  }
  return options.cancelled() ? "cancelled" : "timeout";
}
