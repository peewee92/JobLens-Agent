import {localUrlCaptureOrigin, permitsLocalCaptureRequest} from "@/lib/local-url-capture";
import {randomBytes} from "node:crypto";
import {cookies} from "next/headers";
import {backendProxyResponse} from "@/lib/backend";
import {personalProduct} from "@/lib/product";
import {isPrivateWorkspaceBuild} from "@/lib/workspace-path";

const allowed =
  /^(?:connection|resume-text|profile-plan|profile-calls(?:\/[A-Za-z0-9_-]+)?|jobs\/[A-Za-z0-9_-]+\/(?:review|preparation-calls(?:\/[A-Za-z0-9_-]+)?))$/;
async function forward(request: Request, {params}: {params: Promise<{path: string[]}>}) {
  const parts = (await params).path;
  const path = parts.join("/");
  if (!personalProduct() || parts.some((p) => p.includes("/")) || !allowed.test(path))
    return new Response(null, {status: 404});
  const method = request.method;
  if (
    !isPrivateWorkspaceBuild() &&
    method !== "GET" &&
    !permitsLocalCaptureRequest(request, localUrlCaptureOrigin())
  ) {
    return new Response(null, {status: 403});
  }
  const file = path === "resume-text";
  const hasBody = method === "POST" || method === "PUT";
  if (hasBody && !file && !request.headers.get("content-type")?.startsWith("application/json")) {
    return new Response(null, {status: 415});
  }
  const store = await cookies();
  const local = !isPrivateWorkspaceBuild() && path === "connection";
  if (local && method === "PUT" && !store.has("jl_model")) {
    store.set("jl_model", randomBytes(32).toString("hex"), {httpOnly: true, sameSite: "strict", path: "/"});
  }
  const response = await backendProxyResponse("/api/v1/ai/" + path, {
    method,
    ...(hasBody && {body: file ? await request.formData() : await request.text()}),
    ...(!file && {headers: {"Content-Type": "application/json"}}),
    signal: AbortSignal.timeout(70000),
  });
  if (local && method === "DELETE" && response.ok) store.delete("jl_model");
  response.headers.set("cache-control", "private, no-store");
  return response;
}
export {forward as GET, forward as PUT, forward as DELETE, forward as POST};
