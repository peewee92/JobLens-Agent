"use client";

import {useEffect, useState, type FormEvent} from "react";
import {
  hiringObservationNeedsRecheck, JOB_FACT_CHECKS, jobFactOutcomeLabel, jobFactStorageKey,
  makeJobFactReview, MAX_FACT_EXCERPT, readJobFactReview, WRITTEN_FACT_SOURCES, type JobFactKind,
} from "@/lib/job-fact-review";

export function JobFactReviewPanel({jobId, sourceUrl}: {jobId: string; sourceUrl: string}) {
  return <section className="detail-section" id="job-fact-review" tabIndex={-1} aria-labelledby="job-fact-heading">
    <h2 id="job-fact-heading">投递前核对</h2>
    <p>逐项保留来源原话与核对时间。记录只保存在当前浏览器，不发送给 AI 或招聘方，也不会改变推荐排序。请勿粘贴整份合同、聊天记录或联系方式。</p>
    {sourceUrl ? <p><a href={sourceUrl} target="_blank" rel="noreferrer">打开原始岗位核对 ↗</a></p>
      : <p>没有招聘原页链接时，请记录你实际看到的书面来源，不要从岗位标题推断。</p>}
    <div className="eligibility-result-list">
      {(Object.keys(JOB_FACT_CHECKS) as JobFactKind[]).map(kind => {
        const storageKey = jobFactStorageKey(jobId, sourceUrl, kind);
        return <JobFactRow key={storageKey} kind={kind} storageKey={storageKey} />;
      })}
    </div>
  </section>;
}

function JobFactRow({kind, storageKey}: {kind: JobFactKind; storageKey: string}) {
  const spec = JOB_FACT_CHECKS[kind];
  const [ready, setReady] = useState(false);
  const [saved, setSaved] = useState<ReturnType<typeof readJobFactReview>>(null);
  const [draftOutcome, setDraftOutcome] = useState("unknown");
  const [message, setMessage] = useState("");
  useEffect(() => {
    try {
      const review = readJobFactReview(kind, localStorage.getItem(storageKey));
      setSaved(review);
      setDraftOutcome(review?.outcome ?? "unknown");
      setReady(true);
    } catch { setMessage("当前浏览器不允许保存核对记录。"); }
  }, [kind, storageKey]);

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = makeJobFactReview(kind, draftOutcome, String(data.get("excerpt") ?? ""), new Date(),
      String(data.get("writtenSource") ?? ""));
    if (!next) {
      setMessage(kind === "hiring"
        ? "请填入与选项一致的原页状态原话，例如「BOSS 原页状态栏｜职位已关闭」。没有明确状态时可保存为待核实。"
        : draftOutcome === "written"
        ? kind === "employer"
          ? "请选择书面来源，并摘录明确写出签劳动合同的公司全称的原话；招聘页公司名不够。"
          : "请选择书面来源，并摘录同时说明远程办公和长期适用范围的原话；岗位标题或试用期内可远程不够。"
        : "要保存非「待核实」结果，请填写来源标识与支持这项结论的原话。");
      return;
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setSaved(next);
      setMessage("核对记录已保存到当前浏览器。");
    } catch { setMessage("保存失败，未更改已有记录。"); }
  }

  const isClosed = kind === "hiring" && saved?.outcome === "closed";
  return <article className="eligibility-result-card" aria-label={spec.title}>
    <h3>{spec.title}</h3>
    <p>{spec.guidance}</p>
    <p><strong>{jobFactOutcomeLabel(kind, saved?.outcome ?? "unknown")}</strong>
      {saved?.writtenSource && <> · {WRITTEN_FACT_SOURCES[saved.writtenSource]}</>}
      {saved && <> · 核对时间 <time dateTime={saved.observedAt}>{new Date(saved.observedAt).toLocaleString("zh-CN")}</time></>}
    </p>
    {saved?.excerpt && <blockquote>{saved.excerpt}</blockquote>}
    {kind === "hiring" && saved && hiringObservationNeedsRecheck(saved) &&
      <p className="muted-copy">这是旧记录；请重新打开原页核对当前招聘状态。</p>}
    {isClosed && <p>若不再考虑，可<a href="#job-consideration">单独标记不再考虑</a>，排除当前排序并保留历史。</p>}
    <details>
      <summary>{saved ? "更新核对记录" : "填写核对记录"}</summary>
      {ready && <form className="stack-sm" onSubmit={save}>
        <p><label>核对结论 <select name="outcome" value={draftOutcome} onChange={event => setDraftOutcome(event.target.value)}>
          {Object.entries(spec.options).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label></p>
        {draftOutcome === "written" && <p><label>书面来源 <select name="writtenSource" defaultValue={saved?.writtenSource ?? ""} required>
          <option value="">请选择书面来源</option>
          {Object.entries(WRITTEN_FACT_SOURCES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label></p>}
        <p><label>来源标识与原话 <textarea name="excerpt" maxLength={MAX_FACT_EXCERPT} rows={3}
          placeholder="例如：BOSS 原页状态栏｜职位已关闭" defaultValue={saved?.excerpt ?? ""} /></label></p>
        <button type="submit" className="button-secondary">保存这项核对</button>
      </form>}
    </details>
    {message && <p role="status">{message}</p>}
  </article>;
}
