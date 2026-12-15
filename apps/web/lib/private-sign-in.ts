const VALID_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeSignInEmail(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 254) return null;
  const normalized = value.trim().toLowerCase();
  return VALID_EMAIL.test(normalized) ? normalized : null;
}

export function workspaceCodeRecipients(config: string | undefined): ReadonlySet<string> {
  return new Set((config ?? "").split(",").flatMap(value => {
    const email = normalizeSignInEmail(value);
    return email ? [email] : [];
  }));
}

export type WorkspaceSignIn =
  | {mode: "password"; email: string; password: string}
  | {mode: "sign-up"; email: string; password: string}
  | {mode: "send-verification"; email: string}
  | {mode: "verify-email"; email: string; code: string}
  | {mode: "send-reset"; email: string}
  | {mode: "reset-password"; email: string; code: string; password: string}
  | {mode: "send-code"; email: string}
  | {mode: "verify-code"; email: string; code: string};

export function parseWorkspaceSignIn(data: unknown): WorkspaceSignIn | null {
  if (!data || typeof data !== "object" || !("email" in data)) return null;
  const email = normalizeSignInEmail(data.email);
  if (!email) return null;
  const mode = "mode" in data ? data.mode : "password";
  if (mode === "send-code" || mode === "send-verification" || mode === "send-reset") return {mode, email};
  if (mode === "reset-password" && "code" in data && typeof data.code === "string" && /^[0-9]{6}$/.test(data.code) &&
      "password" in data && typeof data.password === "string" && data.password.length >= 8 && data.password.length <= 128) {
    return {mode, email, code: data.code, password: data.password};
  }
  if ((mode === "verify-code" || mode === "verify-email") && "code" in data && typeof data.code === "string" && /^[0-9]{6}$/.test(data.code)) {
    return {mode, email, code: data.code};
  }
  if ((mode === "password" || mode === "sign-up") && "password" in data && typeof data.password === "string" && data.password.length >= (mode === "sign-up" ? 8 : 1) && data.password.length <= 128) {
    return {mode, email, password: data.password};
  }
  return null;
}
