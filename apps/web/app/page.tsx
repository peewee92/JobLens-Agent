import {publicDemoEnabled} from "@/lib/public-demo";
import {demoEntryPreview, PublicDemoPreview} from "@/components/public-demo-preview";
import {systemReadinessNotice} from "@/components/system-readiness-notice";
import {ServiceError} from "@/components/service-error";
import {personalProduct} from "@/lib/product";
import {WorkbenchView} from "@/components/workbench-view";
import {fetchWorkbench, BackendApiError} from "@/lib/backend";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const preview = await demoEntryPreview("/");
  if (preview) return preview;
  const notice = await systemReadinessNotice("/");
  if (notice) return notice;
  try {
    return <WorkbenchView personal={personalProduct()} data={await fetchWorkbench()} />;
  } catch (error) {
    if (publicDemoEnabled()) return <PublicDemoPreview destination="/" status={error instanceof BackendApiError && error.status === 410 ? "expired" : "unavailable"} />;
    return <ServiceError message={error instanceof BackendApiError ? error.message : "暂时无法连接工作台，请确认后端服务和数据库已就绪后刷新。"} />;
  }
}
