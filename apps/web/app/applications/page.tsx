import {publicDemoEnabled} from "@/lib/public-demo";
import {demoEntryPreview, PublicDemoPreview} from "@/components/public-demo-preview";
import Link from "next/link";
import {Pagination} from "@/components/ui/pagination";
import {ServiceError} from "@/components/service-error";
import {userFacingReadError} from "@/lib/user-facing-errors";
import {Button} from "@/components/ui/button";
import {EmptyState, PageHeading} from "@/components/ui/patterns";
import {Panel} from "@/components/ui/primitives";
import {BackendApiError, fetchWorkbenchWorkspacePage} from "@/lib/backend";

export const dynamic = "force-dynamic";

export default async function ApplicationsPage({searchParams}: {searchParams: Promise<{offset?: string}>}) {
  const preview = await demoEntryPreview("/applications");
  if (preview) return preview;
  const raw = (await searchParams).offset ?? "0";
  if (!/^\d{1,6}$/.test(raw) || Number(raw) > 100000) return <>
    <PageHeading title="工作区页码无效" />
    <Link className="jl-text-link" href="/applications">返回第一页</Link>
  </>;
  const offset = Number(raw);
  try {
    const page = await fetchWorkbenchWorkspacePage(offset);
    return <>
      <PageHeading kicker="求职工作台" title="我的准备"
        description="继续准备简历、面试和行动。这里按最近更新排列，不会自动分析或投递。" />
      {page.items.length ? <Panel><ul className="jl-workspace-list">{page.items.map(workspace => <li key={workspace.workspaceId}>
        <div><Link className="jl-text-link" href={`/applications/${encodeURIComponent(workspace.workspaceId)}`}>{workspace.title}</Link>
          {workspace.openActionCount > 0 && <p>{workspace.openActionCount} 项待完成行动</p>}</div>
        <Link href={`/applications/${encodeURIComponent(workspace.workspaceId)}`}>继续准备 →</Link>
      </li>)}</ul></Panel> : offset > 0
        ? <EmptyState title="这一页没有工作区" description="记录可能已更新，可以返回第一页查看。"
          actions={<Button variant="secondary" asChild><Link href="/applications">返回第一页</Link></Button>} />
        : <EmptyState title="还没有准备材料" description="在「我的岗位」完成匹配，选择目标并点击「开始准备」，生成简历修改建议、面试题和准备清单。"
          actions={<Button asChild><Link href="/jobs">选择目标岗位</Link></Button>} />}
      {page.items.length > 0 && <Pagination label="工作区分页" offset={page.offset} limit={20} count={page.items.length}
        hasMore={page.hasMore} href={next => next === 0 ? "/applications" : `/applications?offset=${next}`} />}
      <Link className="jl-text-link" href="/">返回求职工作台</Link>
    </>;
  } catch (error) {
    if (publicDemoEnabled() && error instanceof BackendApiError && [410, 503, 504].includes(error.status)) {
      return <PublicDemoPreview destination="/applications" status={error.status === 410 ? "expired" : "unavailable"} />;
    }
    const failure = error instanceof BackendApiError ? error : null;
    return <>
      <PageHeading title="我的准备" />
      <ServiceError message={userFacingReadError(failure?.status, failure?.code, "请稍后重试读取工作区。")}
        recovery={failure && [401, 403].includes(failure.status) ? "home" : "retry"} />
    </>;
  }
}
