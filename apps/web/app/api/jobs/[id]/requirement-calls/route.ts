import {backendResponse} from "@/lib/backend";
import {localUrlCaptureOrigin, permitsLocalCaptureRequest} from "@/lib/local-url-capture";

export async function POST(request: Request, {params}: {params: Promise<{id: string}>}) {
  if (process.env.JOBLENS_LOCAL_REQUIREMENT_GATEWAY === "1" && process.env.JOBLENS_LOCAL_PRODUCT === "1") {
    if (!permitsLocalCaptureRequest(request, localUrlCaptureOrigin())) return new Response(null, {status: 403});
    if (!request.headers.get("content-type")?.startsWith("application/json")) return new Response(null, {status: 415});
  }
  const {id} = await params;
  const body = await request.text();
  return backendResponse(`/api/v1/jobs/${encodeURIComponent(id)}/requirement-calls`, {
    method: "POST", headers: {"Content-Type": "application/json"}, body,
  });
}
