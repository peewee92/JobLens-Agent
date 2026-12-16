import {BackendApiError, backendResponse} from "@/lib/backend";
import {workspaceAuth, workspaceCodeAuth} from "@/lib/cloud-auth";
import {parseWorkspaceSignIn, workspaceCodeRecipients} from "@/lib/private-sign-in";
import {executeWorkspaceSignIn} from "@/lib/workspace-session-operations";
import {privateResponseHeaders} from "@/lib/private-routing";
import {hostingOrigin, isPrivateWorkspaceBuild} from "@/lib/workspace-path";
import {isSystemReadiness} from "@/lib/system-readiness";

export const dynamic = "force-dynamic";

function reply(status: number, message?: string) {
  const headers = privateResponseHeaders();
  return status === 204 ? new Response(null, {status, headers}) : Response.json({message}, {status, headers});
}

function checkRequest(request: Request) {
  if (!isPrivateWorkspaceBuild()) return reply(404);
  const origin = hostingOrigin(process.env.JOBLENS_CLOUD_FRONTEND_ORIGIN);
  return !origin || origin !== request.headers.get("origin") ? reply(403, "请从 JobLens 打开登录页面。") : null;
}

// A read-only, authenticated probe; never repeats login or a model request.
export async function GET() {
  if (!isPrivateWorkspaceBuild()) return reply(404);
  try {
    const response = await backendResponse("/api/v1/readiness", {signal: AbortSignal.timeout(10000)});
    if (response.status === 403) return reply(403, "无法打开账号资料，请联系维护者。");
    if (response.status !== 200) return reply(503, "JobLens 暂时不可用。");
    const body: unknown = await response.json();
    return isSystemReadiness(body) && body.ready ? reply(204) : reply(503, "JobLens 暂时不可用。");
  } catch (error) {
    return error instanceof BackendApiError && error.status === 401
      ? reply(401, "登录已结束，请重新登录。") : reply(503, "JobLens 暂时不可用。");
  }
}

export async function POST(request: Request) {
  const rejected = checkRequest(request);
  if (rejected) return rejected;
  try {
    if (!request.headers.get("content-type")?.startsWith("application/json")) return reply(415, "请使用登录表单。");
    const input = parseWorkspaceSignIn(await request.json().catch(() => null));
    if (!input) return reply(422, "请检查邮箱和登录信息。");
    const result = await executeWorkspaceSignIn(input, process.env.JOBLENS_OPEN_REGISTRATION === "1", workspaceCodeRecipients(process.env.JOBLENS_CLOUD_CODE_EMAILS), {
      sendCode: (email, type) => workspaceCodeAuth().emailOtp.sendVerificationOtp({email, type}),
      // Registration is followed by explicit password sign-in; never expose a provider's automatic signup session.
      signUp: (email, password) => workspaceAuth(false).signUp.email({email, password, name: email.split("@")[0] || "用户"}),
      signIn: (email, password) => workspaceAuth().signIn.email({email, password, rememberMe: false}),
      verifyEmail: (email, otp) => workspaceCodeAuth().emailOtp.verifyEmail({email, otp}),
      signInCode: (email, otp) => workspaceCodeAuth().signIn.emailOtp({email, otp}),
      resetPassword: (email, otp, password) => workspaceCodeAuth().emailOtp.resetPassword({email, otp, password}),
    });
    return reply(result.status, result.message);
  } catch {
    return reply(503, "暂时无法登录，请稍后再试。");
  }
}

export async function DELETE(request: Request) {
  const rejected = checkRequest(request);
  if (rejected) return rejected;
  try {
    const disconnected = await backendResponse("/api/v1/ai/connection", {method: "DELETE"}).catch(error => {
      if (error instanceof BackendApiError && (error.status === 401 || error.status === 403)) return new Response(null, {status: 401});
      throw error;
    });
    if (!disconnected.ok && disconnected.status !== 401 && disconnected.status !== 403)
      return reply(409, "模型连接尚未断开，请等待当前请求结束后再退出。");
    const {error} = await workspaceAuth().signOut();
    if (!error) return reply(204);
  } catch { /* Keep the current session visible if sign-out was not confirmed. */ }
  return reply(503, "没能确认退出，请稍后再试。");
}
