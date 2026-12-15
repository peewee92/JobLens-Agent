import Link from "next/link";
import {Button} from "@/components/ui/button";
import {personalProduct} from "@/lib/product";
import {ImportForm} from "@/components/import-form";
import {ImportGuide} from "@/components/import-guide";
import {localUrlCaptureOrigin} from "@/lib/local-url-capture";
import {ManualImportChoices} from "@/components/manual-import-choices";

import {PageHeading} from "@/components/ui/patterns";

export const dynamic = "force-dynamic";

export default async function ImportPage({searchParams}: {searchParams: Promise<{via?: string}>}) {
  const collector = (await searchParams).via === "collector";
  if (personalProduct()) return <div className="jl-section-stack jl-import-page">
    <PageHeading kicker="我的岗位" title="添加岗位" description="导入、去重和筛选不调用模型。保存后可以选择想分析的岗位。" />
    <nav aria-label="添加方式" className="jl-inline">
      <Button asChild variant={collector ? "primary" : "secondary"}><Link href="/import?via=collector" aria-current={collector ? "page" : undefined}>导入 BOSS 插件 JSON</Link></Button>
      <Button asChild variant={collector ? "secondary" : "primary"}><Link href="/import?via=paste" aria-current={!collector ? "page" : undefined}>粘贴岗位描述</Link></Button>
    </nav>
    {collector ? <><ImportForm /><details className="jl-panel"><summary>如何获取完整报告？</summary>
      <p>在 BOSS 直聘页面打开 JobLens 采集插件，采集包含职位详情的岗位，然后点「完整报告」下载 JSON 文件。不要选择诊断报告。</p>
      </details></> : <ManualImportChoices personal urlCapture={!!localUrlCaptureOrigin()} />}
    <Link href="/jobs">返回我的岗位</Link>
  </div>;
  return (
    <div className="jl-section-stack jl-import-page">
      <PageHeading kicker="第 2 步 · 添加岗位" title="添加你正在考虑的岗位"
        description="粘贴招聘描述就能开始。岗位保存后，先核对要求，再比较它和你的经历是否匹配。" />
      <ManualImportChoices urlCapture={!!localUrlCaptureOrigin()} />
      <details className="detail-card">
        <summary>从浏览器插件或岗位文件导入</summary>
        <ImportForm />
        <ImportGuide />
      </details>
      <p className="jl-description jl-import-footnote">这里只添加岗位，不会自动帮你投递。</p>
    </div>
  );
}
