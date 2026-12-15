"use client";

import {callFailure, recoverableDraft} from "@/lib/personal-analysis";
import {connection, ModelDialog} from "./personal-model";
import {workspaceFetch} from "@/lib/workspace-path";
import {DragEvent, FormEvent, useEffect, useRef, useState} from "react";

import type {
  ApiErrorBody,
  EvidenceType,
  ProfileExtractionProposal,
  SkillLevel,
} from "@/lib/contracts";
import {Button} from "@/components/ui/button";
import {FilePicker} from "@/components/ui/file-picker";
import {PendingIndicator} from "@/components/ui/pending-indicator";
import {ActionFeedback} from "@/components/ui/patterns";
import {isResumeText, validateResumeFile} from "@/lib/resume-files";
import {userFacingApiError} from "@/lib/user-facing-errors";

type ProposalState = {
  kind: "idle" | "submitting" | "success" | "error";
  message: string;
};

const evidenceTypeLabels: Record<EvidenceType, string> = {
  work: "工作经历",
  project: "项目经历",
  education: "教育经历",
  achievement: "成果",
  self_report: "本人补充",
};

const skillLevelLabels: Record<SkillLevel, string> = {
  strong: "强项",
  working: "可工作使用",
  basic: "基础了解",
  unknown: "待确认",
};

async function apiMessage(response: Response, selectedFile = false): Promise<string> {
  try {
    const body = (await response.json()) as Partial<ApiErrorBody>;
    if (selectedFile && body.error?.code === "unsupported_resume_document") {
      return "文件内容无法识别为 PDF 或 DOCX。请确认文件没有损坏或被改了后缀，或者直接粘贴简历文字。";
    }
    return userFacingApiError(body, `简历整理失败（${response.status}），请稍后重试。`);
  } catch {
    return `简历整理失败（${response.status}）。`;
  }
}

export function ResumeProposalPanel({
  byok = false,
  personal = false,
  localProfileModel = null,
  onProposalReady,
  onApply,
  onReviewDraft,
  onManualEntry,
  manualEntryLabel = "不用简历，快速填写",
  hideManualEntry = false,
  disabled = false,
}: {
  byok?: boolean;
  personal?: boolean;
  localProfileModel?: boolean | null;
  onProposalReady: (proposal: ProfileExtractionProposal) => boolean;
  onApply: (proposal: ProfileExtractionProposal) => void;
  onReviewDraft: () => void;
  onManualEntry?: () => void;
  manualEntryLabel?: string;
  hideManualEntry?: boolean;
  disabled?: boolean;
}) {
  const [connect, setConnect] = useState(false);
  const authorizeModel = personal || byok || localProfileModel === true;
  const unavailable = !personal && localProfileModel === false;
  const [callPlan, setCallPlan] = useState<{
    planDigest: string; model: string; destination?: string; maxProviderCalls: number; maxOutputTokens: number;
  } | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const inFlight = useRef(false);
  const acknowledgedPrior = useRef<string | null>(null);
  const [source, setSource] = useState<"file" | "text">(byok ? "text" : "file");
  const [resumeText, setResumeText] = useState("");
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [usage, setUsage] = useState("");
  const [proposal, setProposal] = useState<ProfileExtractionProposal | null>(null);
  const [proposalApplied, setProposalApplied] = useState(false);
  const [state, setState] = useState<ProposalState>({kind: "idle", message: ""});
  const [lastDraft, setLastDraft] = useState<string | null>(null);

  useEffect(() => {
    if (!personal) return;
    let active = true;
    void connection().then(session => {
      if (active) setLastDraft(recoverableDraft(session));
    }).catch(() => {}); // A missing receipt must not block manual entry.
    return () => { active = false; };
  }, [personal]);

  function selectResumeFile(file: File | null) {
    if (inFlight.current || disabled || pendingAction) return;
    setSource("file");
    setCallPlan(null); setPendingAction(null);
    setProposal(null); setUsage("");
    setProposalApplied(false);
    if (!file) {
      setResumeFile(null);
      setState({kind: "idle", message: ""});
      return;
    }
    const validationError = validateResumeFile(file, personal);
    if (validationError) {
      setResumeFile(null);
      setState({kind: "error", message: validationError});
      return;
    }
    setResumeFile(file);
    setState({kind: "idle", message: ""});
  }

  function dropResumeFile(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDraggingFile(false);
    if (inFlight.current || disabled || pendingAction) return;
    setSource("file");
    const files = event.dataTransfer.files;
    if (files.length !== 1) {
      setCallPlan(null); setPendingAction(null);
      setProposal(null); setUsage("");
      setProposalApplied(false);
      setResumeFile(null);
      setState({kind: "error", message: "一次请只拖入 1 个 PDF 或 DOCX 文件。"});
      return;
    }
    selectResumeFile(files[0] ?? null);
  }

  async function acceptResponse(response: Response, selectedFile = false) {
    if (!response.ok) {
      setState({kind: "error", message: await apiMessage(response, selectedFile)});
      return;
    }
    const result = (await response.json()) as ProfileExtractionProposal;
    const autoApplied = onProposalReady(result);
    setProposal(result);
    setProposalApplied(autoApplied);
    setState({
      kind: "success",
      message: `已整理 ${result.evidence.length} 条经历、${result.skills.length} 项技能。${autoApplied
        ? "已填入待核对的草稿，尚未保存。"
        : "尚未替换当前资料，请先查看草稿再决定。"}`,
    });
  }

  async function propose(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (inFlight.current || disabled || unavailable || pendingAction || resumeText.trim().length < 50) return;
    inFlight.current = true;
    setSource("text");
    setCallPlan(null); setPendingAction(null);
    setProposal(null); setUsage("");
    setProposalApplied(false);
    setState({kind: "submitting", message: "正在整理你的简历…"});
    try {
      if (authorizeModel) {
        if (personal && !(await connection()).connected) {
          setConnect(true);
          setState({kind:"idle", message:"请先连接模型，简历内容仍保留。"});
          return;
        }
        const r = await workspaceFetch(personal ? "/api/ai/profile-plan" : byok ? "/api/byok/profile-call-plan" : "/api/local/profile-model/plan", {method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({resumeText})});
        if (!r.ok) { setState({kind: "error", message: await apiMessage(r)}); return; }
        setCallPlan(await r.json()); setPendingAction(null);
        setState({kind: "idle", message: "请核对下方调用计划；尚未发送模型请求。"}); return;
      }
      const response = await workspaceFetch("/api/profile-proposals", {
        method: "POST",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({resumeText}),
      });
      await acceptResponse(response);
    } catch {
      setState({kind: "error", message: "暂时无法整理简历，可重试或手动填写。职业资料没有自动保存。"});
    } finally {
      inFlight.current = false;
    }
  }

  async function finishModelResponse(response: Response, requestedId = pendingAction) {
    const record = await response.json();
    if (response.ok && record.status === "failed") {
      setState({kind: "error", message: personal && record.responseStatus ? callFailure(record) : record.errorCode === "provider_model_or_endpoint_missing"
        ? "找不到模型或接口，请在账号设置中检查服务地址、模型名称与请求协议。"
        : record.errorCode === "provider_payment_required"
        ? "模型服务余额或计费不可用，没有得到草稿。可手填经历，或解决计费后重新授权。"
        : record.errorCode === "provider_destination_rejected"
          ? "模型地址未通过本机网络检查，简历没有发出。可先手动填写，或检查网络后重新查看调用计划。"
        : record.errorCode === "provider_auth_failed" || record.errorCode === "provider_forbidden"
          ? "模型服务拒绝了授权，请检查配置，或手填经历。"
          : "没能从这次模型结果整理出可核对的草稿。没有保存或改动职业背景；可以先快速填写一段经历。"});
      setCallPlan(null); setPendingAction(null);
      return;
    }
    if (personal && !response.ok && response.status < 500) {
      setState({kind:"error",message:record.error?.message || "请重新核对本次连接与授权。"});
      setCallPlan(null); setPendingAction(null); return;
    }
    if (!response.ok || record.status !== "completed" || !record.result) throw new Error();
    await acceptResponse(new Response(JSON.stringify(record.result), {status:200}));
    if (personal) {
      setLastDraft(record.actionId);
      setUsage(`${record.model} · ${record.actionId !== requestedId ? "已复用原结果" : "解析记录"} · 输入 / 输出用量：${record.inputTokens ?? "未知"} / ${record.outputTokens ?? "未知"}`);
    }
    setCallPlan(null); setPendingAction(null);
  }

  function unknownResult() {
    setState({kind:"error", message: byok || personal
      ? "还未确认这次请求的结果。可以只查看处理结果，不会再发送简历或重复扣费；也可以先手动填写。"
      : "还未确认这次请求的结果。本地简历服务暂不提供结果查询，无法确定是否已计费。没有自动重试，也没有自动保存职业背景。"});
  }

  async function executePlan() {
    if (!callPlan || pendingAction || disabled || inFlight.current) return;
    inFlight.current = true;
    const id = crypto.randomUUID();
    setPendingAction(id);
    setState({kind:"submitting", message:"正在使用你的模型整理背景…"});
    try {
      await finishModelResponse(await workspaceFetch(personal ? "/api/ai/profile-calls" : byok ? "/api/byok/profile-calls" : "/api/local/profile-model/calls", {method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({actionId:id, planDigest:callPlan.planDigest, confirmed:true, maxProviderCalls:1,
          ...(acknowledgedPrior.current ? {acknowledgedPriorRequestId: acknowledgedPrior.current} : {})})}), id);
    } catch { unknownResult(); }
    finally { inFlight.current = false; }
  }

  async function checkResult(action = pendingAction) {
    if ((!byok && !personal) || !action || disabled || inFlight.current) return;
    inFlight.current = true;
    setState({kind:"submitting", message:"正在查看结果；不会重新发送简历…"});
    try { await finishModelResponse(await workspaceFetch(`/api/${personal ? "ai" : "byok"}/profile-calls/${encodeURIComponent(action)}`, {cache:"no-store"})); }
    catch {
      if (pendingAction) unknownResult();
      else setState({kind:"error", message:"暂时无法读取原草稿。没有发送新请求。"});
    }
    finally { inFlight.current = false; }
  }

  async function proposeFile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resumeFile || disabled || unavailable || inFlight.current || pendingAction) return;
    inFlight.current = true;
    setSource("file");
    setCallPlan(null); setPendingAction(null);
    setProposal(null); setUsage("");
    setProposalApplied(false);
    setState({kind: "submitting", message: "正在读取文件并整理你的简历…"});
    const form = new FormData();
    form.set("file", resumeFile, resumeFile.name);
    try {
      if (personal && isResumeText(resumeFile.name)) {
        const text = new TextDecoder("utf-8", {fatal:true}).decode(await resumeFile.arrayBuffer());
        if (!text.trim() || text.includes("\0")) throw new Error("invalid text");
        setSource("text");
        setResumeText(text);
        setState({kind:"idle", message:"已在浏览器读取原文。可以先删去联系方式，再点击 AI 解析简历。"});
        return;
      }
      const response = await workspaceFetch(personal ? "/api/ai/resume-text" : authorizeModel ? "/api/local/profile-model/file-plan" : "/api/profile-proposals/file", {
        method: "POST",
        body: form,
      });
      if (personal && response.ok) {
        const {resumeText: text} = await response.json();
        setSource("text");
        setResumeText(text);
        setState({kind:"idle", message:"已读取文字，请核对后点击 AI 解析简历。尚未调用模型。"});
        return;
      }
      if (authorizeModel && response.ok) {
        setCallPlan(await response.json());
        setState({kind: "idle", message: "已在本机读取文件；尚未发送给模型。"});
        return;
      }
      await acceptResponse(response, true);
    } catch {
      setState({kind: "error", message: "暂时无法整理简历，可重试或手动填写。职业资料没有自动保存。"});
    } finally {
      inFlight.current = false;
    }
  }

  const busy = state.kind === "submitting";
  const feedback = state.kind === "submitting"
    ? <PendingIndicator label={state.message} slowLabel="比平时慢一些，仍在等待本次处理结果。请不要重复提交。" />
    : state.message && <ActionFeedback tone={state.kind === "error" ? "danger" : "info"}>{state.message}</ActionFeedback>;

  return (
    <section className="panel proposal-panel stack-md" aria-labelledby="resume-proposal-title">
      <div className="section-heading-row">
        <div>
          <p className="eyebrow">第 1 步 · {byok ? "添加简历文字" : "上传简历"}</p>
          <h2 id="resume-proposal-title">{unavailable ? "先填写你的真实经历" : byok ? "粘贴简历，先生成草稿" : "上传简历，先生成草稿"}</h2>
        </div>
        <span className="version-badge">自动填草稿 · 不自动保存</span>
      </div>
      <p className="muted-copy">
        {personal ? "上传简历文件或直接粘贴文字。先核对原文，再由你决定是否交给模型解析。" : byok
          ? "你可以粘贴简历文字。确认调用后，内容才会发送给你选择的模型服务。"
          : authorizeModel
            ? "支持 5 MiB 内、可选中文字的 PDF 或 DOCX。文件在本机读取；只有确认调用后，提取出的文本才会发送给模型服务。"
            : unavailable
              ? "现在没有可用的简历模型。手动填写两项就能开始。"
              : "先读取文件生成待核对的草稿，不会直接保存到职业资料。"}
      </p>

      {personal && lastDraft && !proposal && !resumeFile && !resumeText && !callPlan && !pendingAction &&
        <div className="jl-inline">
          <Button variant="secondary" disabled={busy || disabled} onClick={() => void checkResult(lastDraft)}>恢复上次解析草稿</Button>
          <small>仅读取本次连接中的原始结果，不包含手动修改，不会再次收费。</small>
        </div>}
      {!byok && !unavailable && <form className="proposal-file-form stack-sm" method="post" onSubmit={proposeFile}>
        <div
          className={`file-field compact-file-field drop-file-field${isDraggingFile ? " is-dragging" : ""}`}
          onDragEnter={(event) => {
            event.preventDefault();
            setIsDraggingFile(true);
          }}
          onDragOver={(event) => {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
            setIsDraggingFile(true);
          }}
          onDragLeave={() => setIsDraggingFile(false)}
          onDrop={dropResumeFile}
        >
          <FilePicker title={personal ? "上传 PDF、DOCX、Markdown 或 TXT" : "上传 PDF 或 DOCX"} hint={isDraggingFile ? "松开即可添加文件" : "拖到这里或选择文件 · 最大 5 MiB · 需要可选中的文字"}
            accept={personal ? ".pdf,.docx,.md,.txt" : ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"}
            disabled={busy || disabled || !!pendingAction} invalid={source === "file" && state.kind === "error" && !resumeFile}
            file={resumeFile} onSelect={selectResumeFile} />
        </div>
        <div className="actions">
          <button
            className="button-secondary"
            type="submit"
            disabled={busy || disabled || !!pendingAction || !resumeFile}
          >
            {state.kind === "submitting" ? "处理中…" : personal ? "读取简历文字" : authorizeModel ? "读取文件，查看模型调用计划" : "整理这份简历"}
          </button>
        </div>
        {source === "file" && !(callPlan && pendingAction) ? feedback : null}
      </form>}

      {!unavailable && <details className="resume-text-option" open={byok || (personal && source === "text") || undefined}>
        <summary>{personal ? "查看或粘贴简历文字" : byok ? "粘贴简历文字" : "也可以粘贴简历文字"}</summary>
      <form className="stack-sm" method="post" onSubmit={propose}>
        <div className="field">
          <label htmlFor="resumeText">简历纯文本</label>
          <textarea
            id="resumeText"
            readOnly={busy || disabled || !!pendingAction}
            value={resumeText}
            onChange={(event) => {setResumeText(event.target.value); setCallPlan(null); setPendingAction(null);}}
            rows={10}
            maxLength={byok || personal ? 12000 : 30000}
            placeholder="粘贴简历或项目经历文本。"
          />
        </div>
        <div className="actions proposal-actions">
          <button
            className="button"
            type="submit"
            disabled={busy || disabled || !!pendingAction || resumeText.trim().length < 50 || (personal && resumeText.trim().length > 12000)}
          >
            {state.kind === "submitting" ? "整理中…" : (personal ? "AI 解析简历" : authorizeModel ? "查看模型调用计划" : "整理这段简历文本")}
          </button>
          <span className="muted-copy">{resumeText.trim().length} / {byok || personal ? 12000 : 30000} 字符</span>
        </div>
        {source === "text" && !(callPlan && pendingAction) ? feedback : null}
      </form>
      </details>}

      {usage && <p className="muted-copy">{usage}</p>}
      {personal && resumeText.length > 12000 && <p role="alert">文字超出 12000 字，请先精简后再解析。</p>}
      {connect && <ModelDialog onClose={() => setConnect(false)} onSaved={() => { setConnect(false); void propose(); }} />}
      {callPlan && <section className="notice stack-sm" aria-label="确认本次模型调用">
        <h3>确认本次模型调用</h3>
        <p>简历文本将发给 {callPlan.destination ? `${callPlan.destination} 的 ` : ""}{callPlan.model}。最多发送 {callPlan.maxProviderCalls} 次，最多输出 {callPlan.maxOutputTokens} 个模型计量单位；费用由模型账户承担，此处不估价。</p>
        {acknowledgedPrior.current && !pendingAction && <p>上一次请求结果仍未确认，可能已产生费用；以下授权仅用于新请求。</p>}
        {!pendingAction ? <div className="jl-inline">
          <Button disabled={busy || disabled} onClick={executePlan}>确认发送简历文字并生成草稿</Button>
          <Button variant="secondary" disabled={busy} onClick={() => {
            setCallPlan(null);
            setState({kind: "idle", message: "已取消授权，没有发送简历；输入仍保留。"});
          }}>取消授权</Button>
        </div> : <>
          {feedback}
          {!busy && <div className="jl-inline">
            {(byok || personal) && <Button onClick={() => void checkResult()}>查看处理结果</Button>}
            <details>
              <summary>准备发起新请求</summary>
              <p>上次请求可能已产生费用。新请求需要重新查看内容和次数，再明确授权。</p>
              <Button variant="secondary" onClick={() => {
                acknowledgedPrior.current = pendingAction;
                setCallPlan(null); setPendingAction(null);
                setState({kind: "idle", message: "上次结果仍未确认。本次尚未发送；请重新查看调用计划。"});
              }}>了解，返回制定新计划</Button>
            </details>
          </div>}
        </>}
      </section>}

      {onManualEntry && !hideManualEntry && !proposal && <div className="actions">
        <Button variant={unavailable || state.kind === "error" ? "primary" : "secondary"}
          disabled={busy || disabled} onClick={onManualEntry}>{manualEntryLabel}</Button>
        {state.kind === "error" && <span className="muted-copy">
          {callPlan && pendingAction ? "手动填写不会重新发起刚才的请求。" : authorizeModel ? "想重新解析，请核对输入后重新查看调用计划；不会自动发送。" : "可以更换文件、粘贴文字，或快速手填一段经历。"}
        </span>}
      </div>}

      {proposal ? (
        <div className="proposal-result stack-md">
          {proposalApplied && <button className="button" type="button" onClick={onReviewDraft}>去核对并保存职业背景</button>}
          <details className="resume-draft-sources" open={proposalApplied ? undefined : true}>
            <summary>查看这份草稿与简历原文依据</summary>
          <details className="technical-details">
            <summary>查看技术详情</summary>
            <p className="code">run={proposal.runId} · model={proposal.model} · prompt={proposal.promptVersion}</p>
          </details>
          <h3>{proposal.headline}</h3>
          <p className="muted-copy">
            总工作年限：{proposal.yearsOfExperience ?? "未从原文确认"}
          </p>

          <div className="proposal-grid">
            <section>
              <h3>经历草稿</h3>
              {proposal.evidence.map((item) => (
                <article className="proposal-item" key={item.key}>
                  <strong>{item.summary}</strong>
                  <span className="tag">{evidenceTypeLabels[item.type]}</span>
                  <blockquote>{item.evidenceSpan}</blockquote>
                </article>
              ))}
            </section>
            <section>
              <h3>技能草稿</h3>
              {proposal.skills.map((item) => (
                <article className="proposal-item" key={item.name}>
                  <strong>{item.name}</strong>
                  <span className="tag">{skillLevelLabels[item.level]}</span>
                  <p>
                    依据经历：{item.evidenceKeys.map((key) => proposal.evidence.find((evidence) => evidence.key === key)?.summary ?? key).join("、")}
                  </p>
                </article>
              ))}
            </section>
          </div>

          </details>
          {proposal.warnings.length ? (
            <div className="notice">
              <strong>请重点检查</strong>
              <ul>
                {proposal.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {!proposalApplied && (
            <button
              className="button-secondary"
              type="button"
              disabled={disabled}
              onClick={() => {
                onApply(proposal);
                setProposalApplied(true);
                setState({
                  kind: "success",
                  message: "已用这份 AI 草稿替换当前编辑内容。请检查后再保存。",
                });
              }}
            >
              用这份草稿替换当前编辑内容
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}
