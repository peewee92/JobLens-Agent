import React from "react";
import Link from "next/link";
import {Button} from "./ui/button";
import {PageHeading} from "./ui/patterns";
import {Panel} from "./ui/primitives";
import {FirstUseSteps} from "./first-use-steps";
import {formatDateTime} from "@/lib/format";
import {inputIssueLabel, runStatusLabels, workbenchChangeLabel, type Workbench} from "@/lib/workbench";

export function WorkbenchView({data, personal = false}: {data: Workbench; personal?: boolean}) {
  const {snapshot: view} = data;
  const changes = view.changes.filter(c => c.kind !== "status_changed" && !c.kind.startsWith("application_status_"));
  const action = personal && data.nextAction.code === "analyze_jobs"
    ? {code:"analyze_jobs", label:"选择岗位，进行 AI 分析", href:"/jobs", reason:"每批最多 5 个岗位。先核对要求，再根据你确认的经历分析匹配情况。"}
    : data.nextAction;
  const run = view.currentRun;
  const nextLabel = action.code === "confirm_inputs" && !view.profileVersion ? "上传简历或手填经历" : action.label;
  const hasProgress = Boolean(view.profileVersion || view.searchIntentVersion || view.jobCount ||
    run || view.workspaces.length || changes.length);
  const firstProfile = action.code === "confirm_inputs" && !view.profileVersion;
  return <div className="jl-section-stack jl-workbench">
    <div>
      <PageHeading kicker="求职工作台" title="用真实经历，找到值得准备的岗位"
        description="比较岗位要求和你已经确认的经历，再决定把时间花在哪个机会。" />
      <Panel className="jl-workbench-focus" aria-labelledby="next-action-title">
        <h2 id="next-action-title">{firstProfile ? "先确认你的求职资料" : `下一步：${nextLabel}`}</h2>
        <p>{firstProfile ? "可以上传简历，也可以手填一段真实经历。只有你确认保存的内容才用于匹配。" : action.reason}</p>
        <div className="jl-inline">
          <Button asChild><Link href={action.href}>{nextLabel}</Link></Button>
          {firstProfile && <Link className="jl-text-link" href="/jobs">先浏览岗位</Link>}
        </div>
      </Panel>
    </div>
    <FirstUseSteps snapshot={view} personal={personal} />
    {personal && <p className="muted-copy">整理资料和查看历史无需密钥。首次使用 AI 时连接自己的模型，每次分析前都可以核对内容与请求次数。 <Link href="/connect">模型设置</Link></p>}
    {hasProgress && <Panel className="stack-sm" aria-label="当前准备情况">
      <h2>当前准备情况</h2>
      <details><summary>资料确认与版本详情</summary><p>职业资料：{view.profileVersion ? `已确认 v${view.profileVersion}` : "尚未确认"} · 求职意向：{view.searchIntentVersion ? `已确认 v${view.searchIntentVersion}` : "尚未确认"}</p></details>
      <p>{view.evidenceCount} 项已确认经历证据 · {view.jobCount} 个已导入岗位{run ? ` · 最近分析范围 ${run.jobCount} 个岗位` : ""}</p>
      {view.inputIssueCodes.length ? <ul>{view.inputIssueCodes.map(code => <li key={code}>{inputIssueLabel(code)}</li>)}</ul> : <p>资料与意向已确认；具体岗位的数据质量、要求和证据覆盖仍需逐项核对。</p>}
      <div className="actions"><Link href="/profile">核对我的资料与意向</Link><Link href="/import">添加岗位</Link><Link href="/jobs">检查岗位描述、要求和输入问题</Link></div>
      <p className="muted-copy">导入数量不代表要求已提取或岗位仍在招聘；来源观察时间过旧需要核实，不会据此自动判定关闭。</p>
    </Panel>}
    {run && <Panel className="stack-sm" aria-label="当前分析">
      <h2>当前分析</h2>
      <>
        <p>{run.partial && run.resultId ? "部分范围已保存" : runStatusLabels[run.status] ?? "状态待核实"} · 请求范围 {run.jobCount} 个岗位 · 已确认 {run.targetCount} 个目标</p>
        <div className="actions"><Link href={`/agent?threadId=${encodeURIComponent(run.threadId)}`}>查看本次分析与待处理事项</Link>
          {run.resultId && <Link href={`/agent/results/${encodeURIComponent(run.threadId)}`}>打开本次保存的完整分析</Link>}
          {run.resultId && <Link href={`/agent/results/${encodeURIComponent(run.threadId)}/update`}>核对范围并更新分析</Link>}</div>
        {run.partial && <p className="notice">只完成或复用了 {run.completedReportCount ?? 0} 个岗位的匹配；其余岗位没有在本次完成，不代表已淘汰。请查看保存结果中的范围说明。</p>}
        {run.resultIsCurrent === false && <p className="notice">资料或岗位事实已变化。旧分析仍可查看，不会自动重算或覆盖。</p>}
        {run.status === "completed" && !run.resultId && <p>此历史运行没有保存完整材料，不能用当前计算冒充原始结果；需要新建分析。</p>}
      </>
      <p>打开工作台只查看状态，不会启动分析或调用模型。</p>
      <div className="actions"><Link href="/agent">选择岗位或查看分析历史</Link><Link href="/recommendations">查看同一匹配报告的优先级与分组</Link></div>
    </Panel>}
    {view.workspaces.length > 0 && <Panel aria-label="目标岗位">
      <h2>目标岗位与执行</h2>
      <ul>{view.workspaces.map(workspace => <li key={workspace.workspaceId}>
        <Link href={`/applications/${encodeURIComponent(workspace.workspaceId)}`}>{workspace.title}</Link>
        <p>{workspace.openActionCount} 项待完成行动</p>
        {workspace.currentAnalysisThreadId && <Link href={`/agent/results/${encodeURIComponent(workspace.currentAnalysisThreadId)}`}>查看关联分析、差距与准备材料</Link>}
        {workspace.currentAnalysisThreadId && <p><Link href={`/agent/results/${encodeURIComponent(workspace.currentAnalysisThreadId)}/update`}>从该工作区关联分析更新</Link></p>}
      </li>)}</ul>
      <p className="muted-copy">这里只显示 5 个最近工作区。行动完成只记录进度，不会自动增加职业事实。</p>
      <Link href="/applications">查看全部求职工作区</Link>
    </Panel>}
    {changes.length > 0 && <Panel aria-label="最近变化">
      <h2>最近变化</h2>
      <ul>{changes.map((change, i) => <li key={`${change.kind}-${change.occurredAt}-${i}`}>
        <Link href={change.href}>{workbenchChangeLabel(change.kind)}</Link><small> · <time dateTime={change.occurredAt}>{formatDateTime(change.occurredAt)}</time>（北京时间）</small>
      </li>)}</ul>
      <p>这里汇总实际保存的事实和事件，不把点击按钮当成业务完成。</p>
    </Panel>}
  </div>;
}
