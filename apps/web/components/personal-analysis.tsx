"use client";
import Link from "next/link";
import {useEffect, useRef, useState, type ReactNode} from "react";
import {workspaceFetch, workspacePath} from "@/lib/workspace-path";
import {
  callFailure,
  MAX_BATCH,
  nextStage,
  priority,
  recommendation,
  shouldStopBatch,
  unchangedSuggestion,
  type Material,
  type Plan,
  type Receipt,
  type Review,
  type Stage,
} from "@/lib/personal-analysis";
import {connection, ModelDialog} from "./personal-model";
import {Button} from "./ui/button";

const names = {requirement: "提取岗位要求", semantic: "分析匹配情况", preparation: "生成准备材料"};
const blockers: Record<string, string> = {
  description_not_extractable: "岗位正文不完整，请用插件重新采集完整详情。",
  description_outside_call_limit: "岗位正文需为 40 至 12000 字，请补充或精简。",
  job_unavailable: "岗位已失效，请先核对招聘状态。",
  live_provider_not_configured: "模型连接已失效，请重新连接。",
  semantic_input_outside_call_limit: "本次要发送的内容过长，请先精简资料。",
  match_inputs_not_ready: "请先确认简历、求职方向和岗位要求。",
};
function jobUrl(id: string) {
  return "/api/jobs/" + encodeURIComponent(id);
}
function aiUrl(id: string) {
  return "/api/ai/jobs/" + encodeURIComponent(id);
}
function receiptUrl(id: string, stage: Stage) {
  return (stage === "preparation" ? aiUrl(id) : jobUrl(id)) + "/" + stage + "-calls";
}

async function request<T>(url: string, body?: unknown): Promise<T> {
  const r = await workspaceFetch(
    url,
    body
      ? {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)}
      : {cache: "no-store"},
  );
  const data = await r.json();
  if (!r.ok)
    throw new Error(blockers[data.error?.code] || data.error?.message || "请先核对经历、求职方向与岗位要求。");
  return data;
}

function Materials({row, material}: {row: Review; material: Material}) {
  const {resume, interview, checklist} = material.result;
  const [copied, setCopied] = useState("");
  const item = (ref: string) =>
    row.match?.reportId === material.reportId ? row.match.items.find((i) => i.requirementId === ref) : null;
  function citations(ref: string, ids: string[]) {
    const fact = item(ref);
    return fact?.evidence.filter((_, i) => ids.includes(fact.evidenceIds[i])).join("；");
  }
  return (
    <section className="jl-ai-flow">
      <p className="muted-copy">
        {material.model} · 已保存 · {material.createdAt.slice(0, 10)} · 输入 / 输出用量：
        {material.inputTokens ?? "未知"} / {material.outputTokens ?? "未知"}。建议仅供核对，不会改写原简历。
      </p>
      <h2>简历怎么改</h2>
      {!resume.length && <p>目前没有可直接引用的经历，请先补充真实项目或工作内容。</p>}
      {resume.map((r, i) => {
        const original = citations(r.requirementId, [r.evidenceId]);
        const unchanged = unchangedSuggestion(original, r.suggestion);
        const wording = unchanged && original ? original : r.suggestion;
        return (
          <div key={i} className="stack-sm">
            <strong>{item(r.requirementId)?.text}</strong>
            <p>{r.advice}</p>
            {unchanged && <small>模型给出的表述与原文相同，请参考上方修改理由。</small>}
            <blockquote>{wording}</blockquote>
            <div className="jl-inline">
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(wording);
                    setCopied(wording);
                  } catch {
                    setCopied("failed");
                  }
                }}
              >
                {copied === wording ? "已复制" : unchanged ? "复制原文" : "复制建议表述"}
              </Button>
              {copied === "failed" && <span>请选中文字复制。</span>}
            </div>
            {original && !unchanged && <small>原文：{original}</small>}
          </div>
        );
      })}
      <h2>面试怎么答</h2>
      <p className="muted-copy">这些是模拟提问。简历未提及不代表你没有做过，请按真实经历回答。</p>
      {interview.map((q, i) => (
        <details key={i} open={i === 0}>
          <summary>{q.question}</summary>
          <p>
            <strong>考察重点：</strong>
            {q.focus}
          </p>
          <p>
            <strong>回答思路：</strong>
            {q.outline}
          </p>
          {citations(q.requirementId, q.evidenceIds) ? (
            <p>相关经历：{citations(q.requirementId, q.evidenceIds)}</p>
          ) : null}
        </details>
      ))}
      <h2>准备清单</h2>
      <ol>
        {checklist.map((task, i) => (
          <li key={i}>{task.task}</li>
        ))}
      </ol>
    </section>
  );
}

type Pending = {row: Review; plan: Plan; stage: Stage};
type Unknown = {id: string; url: string; title: string; uncertain?: boolean};
function prior(p: Pending) {
  return p.stage === "preparation" ? p.row.latestRequest : p.plan.latestRequest;
}

export function PersonalAnalysis({
  id,
  workspace = false,
  localRequirementGateway = false,
  children,
}: {
  id?: string;
  workspace?: boolean;
  localRequirementGateway?: boolean;
  children?: ReactNode;
}) {
  const [rows, setRows] = useState<Review[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [plans, setPlans] = useState<Pending[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [progress, setProgress] = useState("");
  const [notes, setNotes] = useState<string[]>([]);
  const [unknown, setUnknown] = useState<Unknown[]>([]);
  const [connect, setConnect] = useState(false);
  const [checked, setChecked] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const acknowledged = useRef(new Set<string>());
  const active = useRef(false);
  const resume = useRef<() => void>(() => {});
  const busy = Boolean(progress);
  function error(e: unknown, title = "") {
    setErrors((list) => [
      ...list,
      title +
        (e instanceof Error && !/fetch|json|network/i.test(e.message) ? e.message : "连接暂不可用，请重新读取。"),
    ]);
  }
  async function run(label: string, fn: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setErrors([]);
    setProgress(label);
    setChecked(false);
    try {
      await fn();
    } catch (e) {
      error(e);
    } finally {
      active.current = false;
      setProgress("");
    }
  }
  async function read(ids: string[]) {
    const results = await Promise.all(
      ids.map(async (job) => {
        try {
          return await request<Review>(aiUrl(job) + "/review");
        } catch (e) {
          error(e, "岗位读取失败：");
          return null;
        }
      }),
    );
    const current = results.filter((r): r is Review => !!r);
    setRows(current);
    return current;
  }
  useEffect(() => {
    if (id)
      void run("正在读取已保存的结果…", async () => {
        await read([id]);
      });
  }, [id]);

  async function preview(stage: Stage, targets: Review[]) {
    if (targets.length === 0 || targets.length > MAX_BATCH) return;
    setPlans([]);
    setChecked(false);
    const configuredGateway = localRequirementGateway && stage === "requirement";
    if (!configuredGateway && !(await connection()).connected) {
      resume.current = () => void run("正在检查分析范围…", () => preview(stage, targets));
      setConnect(true);
      return;
    }
    const ready: Pending[] = [];
    for (const target of targets) {
      try {
        const row = await request<Review>(aiUrl(target.jobId) + "/review");
        if (nextStage(row) !== stage) throw new Error("状态已变化，请重新读取，已有结果无需再次付费。");
        const plan =
          stage === "preparation"
            ? row.preparationPlan
            : await request<Plan>(jobUrl(row.jobId) + "/" + stage + "-call-plan");
        if (!plan || plan.available === false)
          throw new Error(blockers[plan?.blockerCode || ""] || "还不能分析，请核对岗位和简历。");
        const p = {row, plan, stage};
        const previous = prior(p);
        if (
          previous?.status === "running" ||
          (previous?.status === "uncertain" && !acknowledged.current.has(previous.actionId))
        ) {
          const url = receiptUrl(row.jobId, stage) + "/" + encodeURIComponent(previous.actionId);
          setUnknown((list) =>
            list.some((x) => x.url === url) ? list : [...list, {title: row.title, id: row.jobId, url}],
          );
          throw new Error(callFailure(previous));
        }
        ready.push(p);
      } catch (e) {
        error(e, target.title + "：");
      }
    }
    setPlans(ready);
    if (ready.length) panel.current?.scrollIntoView({block: "start"});
  }
  function choose(stage: Stage, targets: Review[]) {
    void run("正在检查分析范围…", () => preview(stage, targets));
  }
  async function confirm(row: Review) {
    if (!row.review) return;
    const {extractionId, inputHash, factsDigest} = row.review;
    await request(jobUrl(row.jobId) + "/requirement-confirmations", {
      actionId: crypto.randomUUID(),
      confirmed: true,
      extractionId,
      inputHash,
      factsDigest,
    });
    await read(rows.map((r) => r.jobId));
  }
  async function openWorkspace(jobId: string) {
    const {workspaceId} = await request<{workspaceId: string}>("/api/application-workspaces", {
      jobId,
      actorId: "local-user",
      idempotencyKey: "web-application-workspace:" + jobId,
    });
    if (!workspaceId) throw new Error("未确认保存，请先查看我的准备。");
    return workspacePath("/applications/" + encodeURIComponent(workspaceId));
  }
  function report(title: string, record: Receipt) {
    if (record.status === "completed")
      setNotes((list) => [
        ...list,
        title +
          " · " +
          record.model +
          " · " +
          record.attempts +
          " 次请求 · 输入 / 输出用量：" +
          (record.inputTokens ?? "未知") +
          " / " +
          (record.outputTokens ?? "未知"),
      ]);
    else error(new Error(callFailure(record)), title + "：");
  }
  async function send() {
    if (!checked || !plans.length || plans.length > MAX_BATCH) return;
    setNotes([]);
    setPlans([]);
    for (const [i, {row, plan, stage}] of plans.entries()) {
      setProgress(names[stage] + " " + (i + 1) + " / " + plans.length + " · " + row.title);
      const actionId = crypto.randomUUID();
      const url = receiptUrl(row.jobId, stage);
      const pending = {url: url + "/" + actionId, title: row.title, id: row.jobId};
      const previous = prior({row, plan, stage});
      const priorId =
        previous?.status === "uncertain" && acknowledged.current.has(previous.actionId)
          ? previous.actionId
          : undefined;
      let destination = "";
      if (stage === "preparation" && !workspace) destination = await openWorkspace(row.jobId);
      try {
        const r = await workspaceFetch(url, {
          method: "POST",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify({
            actionId,
            planDigest: plan.planDigest,
            confirmed: true,
            maxProviderCalls: 1,
            acknowledgedPriorRequestId: priorId,
          }),
        });
        if (r.status === 408) throw new Error();
        const record = await r.json();
        if (r.status >= 500 && record.error?.code !== "model_capacity") throw new Error();
        if (!r.ok) {
          error(new Error(record.error?.message || "本次授权已失效，请重新核对。"), row.title + "：");
          // A direct HTTP rejection must stop the same batch as a failure receipt.
          if (shouldStopBatch({responseStatus: r.status, gatewayReason: record.error?.details?.reason})) break;
          continue;
        }
        if (!["completed", "failed"].includes(record.status)) throw new Error();
        report(row.title, record);
        if (record.status === "completed" && destination) {
          window.location.assign(destination);
          return;
        }
        if (shouldStopBatch(record)) break;
      } catch {
        setUnknown((list) => [...list, pending]);
        break;
      }
    }
    await read(rows.map((r) => r.jobId));
  }
  async function lookup(u: Unknown) {
    const record = await request<Receipt>(u.url);
    report(u.title, record);
    if (record.status === "uncertain")
      setUnknown((list) => list.map((x) => (x.url === u.url ? {...x, uncertain: true} : x)));
    if (["completed", "failed"].includes(record.status)) setUnknown((list) => list.filter((x) => x.url !== u.url));
    await read(rows.map((r) => r.jobId));
  }
  const waiting = (stage: Stage) =>
    rows.filter((row) => nextStage(row) === stage && !unknown.some((u) => u.id === row.jobId));
  const extracting = waiting("requirement"),
    matching = waiting("semantic");
  const noPlan = !plans.length && !busy;
  return (
    <div ref={panel} className="jl-ai-flow" aria-busy={busy}>
      {!id && (
        <div className="jl-inline jl-panel">
          <Button
            disabled={busy || !selected.length}
            onClick={() =>
              void run("正在读取所选岗位…", async () => {
                setPlans([]);
                const items = await read(selected);
                const todo = items.filter((row) => nextStage(row) === "requirement");
                if (todo.length) await preview("requirement", todo);
              })
            }
          >
            AI 分析已选岗位（{selected.length} / 5）
          </Button>
          <span className="muted-copy">请在下方勾选。先核对内容，确认后才会调用模型。</span>
        </div>
      )}
      {progress && <p role="status">{progress}</p>}
      {connect && (
        <ModelDialog
          onClose={() => setConnect(false)}
          onSaved={() => {
            setConnect(false);
            resume.current();
          }}
        />
      )}
      {errors.length > 0 && (
        <div role="alert" className="jl-callout">
          {errors.map((text, i) => (
            <p key={i}>{text}</p>
          ))}
          <div className="jl-inline" style={{gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8}}>
            <Link href="/connect" target="_blank">
              检查模型设置
            </Link>
            <span aria-hidden="true">·</span>
            <Link href="/profile">核对我的背景</Link>
            {id && (
              <Button
                disabled={busy}
                variant="secondary"
                onClick={() =>
                  void run("正在重新读取…", async () => {
                    await read([id]);
                  })
                }
              >
                重新读取
              </Button>
            )}
          </div>
        </div>
      )}
      {unknown.map((u) => (
        <div key={u.url} className="jl-callout" role="alert">
          <p>{u.title}：本次请求结果未知，可能已产生费用，未自动重发。</p>
          <Button disabled={busy} onClick={() => void run("查询中…", () => lookup(u))}>
            查询原请求
          </Button>
          {u.uncertain && (
            <Button
              disabled={busy}
              variant="secondary"
              onClick={() => {
                acknowledged.current.add(decodeURIComponent(u.url.split("/").pop()!));
                setUnknown((list) => list.filter((x) => x.url !== u.url));
                setErrors([]);
              }}
            >
              我已核对可能的费用，返回授权前
            </Button>
          )}
        </div>
      ))}
      {notes.length > 0 && (
        <div role="status">
          {notes.map((n, i) => (
            <p key={i}>{n}</p>
          ))}
        </div>
      )}
      {plans.length > 0 && (
        <section className="jl-panel jl-ai-flow">
          <h2>
            {names[plans[0].stage]} · {plans.length} 个岗位
          </h2>
          <p>
            按下面的顺序逐个发送，每个岗位最多 1 次，共最多 {plans.length} 次。
            {localRequirementGateway && plans[0].stage === "requirement"
              ? "通过已配置的本地网关转发；不会自动重试或切备用。"
              : "费用由你的模型账户承担。"}
          </p>
          {plans.map(({row, plan, stage}) => (
            <details key={row.jobId}>
              <summary>
                {row.title} · {plan.model} · 查看发送内容
              </summary>
              {stage === "requirement" ? (
                <p className="jl-ai-outline">{row.description}</p>
              ) : (
                <ul>
                  {plan.requirements?.map((item, i) => (
                    <li key={i}>
                      {typeof item === "string" ? (
                        item
                      ) : (
                        <>
                          {item.requirementText}
                          <p>{item.candidates.map((c) => c.summary).join("；") || "未找到相关经历"}</p>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {stage === "preparation" && (
                <p>
                  发送已核对要求、匹配判断及引用经历：{plan.evidence?.join("；") || "没有可引用的经历"}
                  。一次生成简历建议、面试题和清单。
                </p>
              )}
              <small>最多输出 {plan.maxOutputTokens} 个模型计量单位</small>
            </details>
          ))}
          {plans.some((p) => prior(p)?.status === "uncertain") && (
            <p role="alert">原请求可能已计费。本次为新请求，可能再次产生费用。</p>
          )}
          <label className="jl-ai-choice">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            {localRequirementGateway && plans[0].stage === "requirement"
              ? "我确认以上范围，并授权此网关请求一次"
              : "我确认以上范围并使用自己的模型账户付费"}
          </label>
          <div className="jl-inline">
            <Button disabled={busy || !checked} onClick={() => void run("正在提交…", send)}>
              确认并{names[plans[0].stage]}
            </Button>
            <Button variant="secondary" onClick={() => setPlans([])}>
              取消
            </Button>
          </div>
        </section>
      )}
      {noPlan && extracting.length > 0 && (
        <div>
          <Button onClick={() => choose("requirement", extracting)}>
            AI 分析岗位 · 提取要求（{extracting.length}）
          </Button>
        </div>
      )}
      {rows
        .filter((row) => row.review || !plans.length)
        .map((row) => (
          <section key={row.jobId} className="jl-panel jl-ai-flow">
            {!id && (
              <h2>
                <Link href={"/jobs/" + encodeURIComponent(row.jobId)}>{row.title}</Link>
              </h2>
            )}
            {row.review && (
              <details open={!row.confirmed}>
                <summary>{row.confirmed ? "已核对岗位要求" : "对照原文核对岗位要求"}</summary>
                {!row.confirmed && <p className="jl-ai-outline">{row.description}</p>}
                <ol>
                  {row.review.requirements.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ol>
                {!row.confirmed && (
                  <Button disabled={!noPlan} onClick={() => void run("正在确认…", () => confirm(row))}>
                    要求无误，确认用于匹配
                  </Button>
                )}
              </details>
            )}
            {row.match && (
              <>
                <div>
                  <p className="jl-kicker">匹配分析 · {row.match.model}</p>
                  <h2>{recommendation[row.match.recommendation]}</h2>
                </div>
                <details open={!workspace || nextStage(row) !== "done"}>
                  <summary>查看匹配理由和优先准备项</summary>
                  <p>{priority(row.match)}</p>
                  {row.match.preferences.length > 0 && (
                    <details open={row.match.preferences.some((p) => p.status === "missing")}>
                      <summary>求职偏好 · 规则核查</summary>
                      <ul>
                        {row.match.preferences.map((p, i) => (
                          <li key={i}>
                            {p.status === "missing" ? "明确冲突" : p.status === "matched" ? "符合" : "待核实"}：
                            {p.reason}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <h3>逐项匹配依据</h3>
                  {row.match.items.map((r) => (
                    <div className="jl-ai-fact" key={r.requirementId}>
                      <strong>
                        {r.verdict === "matched"
                          ? "有依据"
                          : r.verdict === "partial"
                            ? "部分符合"
                            : r.ruleStatus === "missing"
                              ? "明确冲突"
                              : "待核实"}{" "}
                        · {r.text}
                      </strong>
                      <p>规则核查：{r.ruleStatus === "missing" ? "存在明确冲突" : r.ruleStatus === "matched" ? "已核实" : "仅凭规则不能确定"}</p>
                      <p>{r.ruleStatus === "missing" ? "冲突依据" : "综合判断（模型与规则）"}：{r.reason}</p>
                      {r.evidence.length > 0 && <small>你的经历：{r.evidence.join("；")}</small>}
                    </div>
                  ))}
                </details>
                {nextStage(row) === "preparation" && (
                  <div>
                    <Button
                      disabled={!noPlan || unknown.some((u) => u.id === row.jobId)}
                      onClick={() => choose("preparation", [row])}
                    >
                      开始准备
                    </Button>
                  </div>
                )}
                {nextStage(row) === "done" && !workspace && (
                  <div>
                    <Button
                      disabled={busy}
                      onClick={() =>
                        void run("正在打开…", async () => window.location.assign(await openWorkspace(row.jobId)))
                      }
                    >
                      查看已保存的准备材料
                    </Button>
                  </div>
                )}
              </>
            )}
            {workspace &&
              row.materials.map((material) =>
                material.reportId === row.match?.reportId ? (
                  <Materials key={material.actionId} row={row} material={material} />
                ) : (
                  <details key={material.actionId}>
                    <summary>历史准备材料 · {material.createdAt.slice(0, 10)}</summary>
                    <Materials row={row} material={material} />
                  </details>
                ),
              )}
            {!row.review && !plans.length && <p>还没有可用的岗位要求。先提取、再核对，不会自动调用模型。</p>}
          </section>
        ))}
      {noPlan && matching.length > 0 && (
        <div>
          <Button onClick={() => choose("semantic", matching)}>AI 匹配已确认的岗位（{matching.length}）</Button>
        </div>
      )}
      {!id && (
        <div
          onChange={(e) => {
            const field = e.target as HTMLInputElement;
            if (field.name !== "analysisJob") return;
            if (busy || (field.checked && selected.length >= MAX_BATCH)) {
              field.checked = !field.checked;
              if (!busy) setErrors(["每批最多选择 5 个岗位。"]);
              return;
            }
            setSelected(field.checked ? [...selected, field.value] : selected.filter((s) => s !== field.value));
            setPlans([]);
            setRows([]);
            setErrors([]);
            setNotes([]);
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
