import type {WorkspaceSignIn} from "./private-sign-in";

type Failure = {status?: number; code?: string} | null;
type Result = {error: Failure};
export type WorkspaceAuthOperations = {
  sendCode(email: string, type: "sign-in" | "email-verification" | "forget-password"): Promise<Result>;
  signUp(email: string, password: string): Promise<Result>;
  signIn(email: string, password: string): Promise<Result>;
  verifyEmail(email: string, code: string): Promise<Result>;
  signInCode(email: string, code: string): Promise<Result>;
  resetPassword(email: string, code: string, password: string): Promise<Result>;
};

/** No account enumeration; one explicit provider operation per user action. */
export async function executeWorkspaceSignIn(input: WorkspaceSignIn, signup: boolean, recipients: ReadonlySet<string>, auth: WorkspaceAuthOperations): Promise<{status: number; message?: string}> {
  const {mode, email} = input;
  if (["sign-up", "send-verification", "verify-email"].includes(mode) && !signup)
    return {status: 403, message: "暂未开放注册。"};
  if (mode === "send-code" || mode === "send-verification" || mode === "send-reset") {
    if (mode === "send-reset" || signup || recipients.has(email)) {
      const {error} = await auth.sendCode(email, mode === "send-code" ? "sign-in" : mode === "send-reset" ? "forget-password" : "email-verification");
      if (error) return {status: error.status === 429 ? 429 : 503, message: mode === "send-code" ? "暂时无法发送验证码，请稍后再试，或使用密码登录。" : "暂时无法发送验证码，请稍后再试。"};
    }
    return {status: 202, message: mode === "send-code" && signup ? "如果邮箱可用，请查收验证码；未收到请检查垃圾邮件，或使用密码登录。" : signup || mode === "send-reset" ? "如果邮箱可用，请查收验证码；未收到请检查垃圾邮件。" : "如果这个邮箱已受邀，请查收验证码。若没收到，请检查垃圾邮件或联系维护者。"};
  }
  if (mode === "sign-up") {
    const {error} = await auth.signUp(email, input.password);
    // Neon SDK normalizes Better Auth's duplicate-email response to validation_failed (422).
    // Keep the same deliberately conditional response for all such validated input failures.
    if (error && !["USER_ALREADY_EXISTS", "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"].includes(error.code ?? "") &&
      !(error.status === 422 && error.code === "validation_failed")) return {status: error.status === 429 ? 429 : 503, message: "暂时无法注册，请稍后再试。"};
    return {status: 202, message: "如果注册成功，请使用邮箱和密码登录；已有账号请直接登录或找回密码。"};
  }
  if (mode === "verify-code" && !signup && !recipients.has(email)) return {status: 401, message: "验证码不正确或已过期，请核对邮件或重新获取。"};
  const {error} = mode === "reset-password" ? await auth.resetPassword(email, input.code, input.password)
    : mode === "verify-email" ? await auth.verifyEmail(email, input.code)
    : mode === "verify-code" ? await auth.signInCode(email, input.code)
    : await auth.signIn(email, input.password);
  if (!error && mode === "reset-password") return {status: 202, message: "密码已重置，请使用新密码登录。"};
  if (!error && mode === "verify-email") return {status: 202, message: "邮箱已验证，请使用密码登录。"};
  if (!error) return {status: 204};
  if (error.status === 429) return {status: 429, message: "尝试次数过多，请稍后再登录。"};
  if ([400, 401, 403, 404, 422].includes(error.status ?? 0)) return {status: 401, message: mode === "password" ? "登录未成功。请核对邮箱与密码，或改用邮箱验证码。" : "验证码不正确或已过期，请核对邮件或重新获取。"};
  return {status: 503, message: "暂时无法登录，请稍后再试。"};
}
