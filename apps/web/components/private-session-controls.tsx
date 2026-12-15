"use client";

import {useEffect, useRef, useState, type FormEvent} from "react";
import {Button} from "@/components/ui/button";
import {Field} from "@/components/ui/primitives";
import type {WorkspaceSignIn} from "@/lib/private-sign-in";
import {workspaceFetch, workspacePath} from "@/lib/workspace-path";

async function workspaceSession(method: "POST" | "DELETE", fields?: WorkspaceSignIn) {
  const response = await workspaceFetch("/api/workspace-session", {
    method, ...(fields && {headers: {"Content-Type": "application/json"}, body: JSON.stringify(fields)}),
  });
  if (response.status === 204) return "";
  const body = await response.json().catch(() => null);
  if (response.status === 202 && typeof body?.message === "string") return body.message;
  throw new Error(typeof body?.message === "string" ? body.message : "暂时无法连接，请稍后再试。");
}

export function PrivateSignInForm({codeEnabled, signup = false}: {codeEnabled: boolean; signup?: boolean}) {
  const [mode, setMode] = useState<"code" | "password" | "register" | "reset">(codeEnabled ? "code" : "password");
  const [emailSent, setEmailSent] = useState("");
  const [notice, setNotice] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(0);
  const running = useRef(false);
  const emailField = useRef<HTMLInputElement>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const codeStep = mode !== "password" && Boolean(emailSent);
  useEffect(() => {
    if (codeStep) codeField.current?.focus();
  }, [codeStep]);
  useEffect(() => {
    if (!resendAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [resendAt]);
  const waitSeconds = Math.max(0, Math.ceil((resendAt - now) / 1000));
  function noteSent() { const now = Date.now(); setNow(now); setResendAt(now + 60000); }
  function resetMode(nextMode: "code" | "password" | "register" | "reset") {
    setMode(nextMode);
    setEmailSent("");
    setNotice("");
    setMessage("");
    emailField.current?.focus();
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current) return;
    const values = new FormData(event.currentTarget);
    running.current = true;
    setPending(true);
    setMessage("");
    const email = String(values.get("email"));
    try {
      if (mode === "reset" && !emailSent) {
        setNotice(await workspaceSession("POST", {mode: "send-reset", email}));
        setEmailSent(email);
        noteSent();
        running.current = false;
        setPending(false);
        return;
      }
      if (mode === "reset") {
        const password = String(values.get("password"));
        if (password !== String(values.get("confirmPassword"))) throw new Error("两次输入的密码不一致。");
        const result = await workspaceSession("POST", {mode: "reset-password", email: emailSent, code: String(values.get("code")), password});
        resetMode("password");
        setNotice(result);
        running.current = false;
        setPending(false);
        return;
      }
      if (mode === "register" && !emailSent) {
        const password = String(values.get("password"));
        if (password !== String(values.get("confirmPassword"))) throw new Error("两次输入的密码不一致。");
        setNotice(await workspaceSession("POST", {mode: "sign-up", email, password}));
        setEmailSent(email);
        noteSent();
        running.current = false;
        setPending(false);
        return;
      }
      if (mode === "code" && !emailSent) {
        setNotice(await workspaceSession("POST", {mode: "send-code", email}));
        setEmailSent(email);
        noteSent();
        running.current = false;
        setPending(false);
        return;
      }
      if (mode === "register") {
        const result = await workspaceSession("POST", {mode: "verify-email", email: emailSent, code: String(values.get("code"))});
        resetMode("password");
        setNotice(result);
        running.current = false;
        setPending(false);
        return;
      }
      await workspaceSession("POST", mode === "code"
        ? {mode: "verify-code", email: emailSent, code: String(values.get("code"))}
        : {mode: "password", email, password: String(values.get("password"))});
      window.location.replace(workspacePath("/"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "暂时无法登录。");
      running.current = false;
      setPending(false);
      (codeStep ? codeField.current : mode === "password" ? passwordField.current : emailField.current)?.focus();
    }
  }
  async function resendVerification() {
    if (running.current || !emailSent || waitSeconds > 0) return;
    running.current = true;
    setPending(true);
    setMessage("");
    try {
      const sendMode = mode === "register" ? "send-verification" : mode === "reset" ? "send-reset" : "send-code";
      setNotice(await workspaceSession("POST", {mode: sendMode, email: emailSent}));
      noteSent();
    }
    catch (error) { setMessage(error instanceof Error ? error.message : "暂时无法发送验证码。"); }
    finally { running.current = false; setPending(false); }
  }
  const action = mode === "password" ? "登录" : mode === "register" ? (codeStep ? "验证邮箱" : "注册") : mode === "reset" ? (codeStep ? "重置密码" : "获取重置验证码") : codeStep ? (signup ? "登录 / 注册" : "登录") : "获取邮箱验证码";
  return <form className="jl-private-sign-in-form" method="post" onSubmit={submit}>
    <Field id="workspace-email" label="邮箱"><input ref={emailField} id="workspace-email" name="email" type="email" autoComplete="username" maxLength={254} required readOnly={pending || codeStep} /></Field>
    {(mode === "password" || (mode === "register" && !codeStep) || (mode === "reset" && codeStep)) && <Field id="workspace-password" label={mode === "reset" ? "新密码" : "密码"}><input ref={passwordField} id="workspace-password" name="password" type="password" autoComplete={mode !== "password" ? "new-password" : "current-password"} minLength={mode !== "password" ? 8 : undefined} maxLength={128} required /></Field>}
    {((mode === "register" && !codeStep) || (mode === "reset" && codeStep)) && <Field id="workspace-confirm-password" label="确认密码"><input id="workspace-confirm-password" name="confirmPassword" type="password" autoComplete="new-password" minLength={8} maxLength={128} required /></Field>}
    {codeStep && <Field id="workspace-code" label="邮件中的 6 位验证码"><input ref={codeField} id="workspace-code" name="code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></Field>}
    {notice && <p className="jl-callout" role="status">{notice}</p>}
    {message && <p className="jl-callout" data-tone="danger" role="alert">{message}</p>}
    <div className="jl-inline jl-private-sign-in-actions">
      <Button type="submit" disabled={pending}>{pending ? "正在处理…" : action}</Button>
      {codeStep && <Button type="button" variant="subtle" disabled={pending || waitSeconds > 0} onClick={() => void resendVerification()}>{waitSeconds > 0 ? `${waitSeconds} 秒后可重新发送` : "重新发送验证码"}</Button>}
      {codeStep && <Button type="button" variant="subtle" disabled={pending} onClick={() => resetMode(mode === "register" ? "register" : mode === "reset" ? "reset" : "code")}>修改邮箱或重新开始</Button>}
      {mode === "password" && <Button type="button" variant="subtle" disabled={pending} onClick={() => resetMode("reset")}>忘记密码？</Button>}
      {mode === "reset" && <Button type="button" variant="subtle" disabled={pending} onClick={() => resetMode("password")}>返回登录</Button>}
      {signup && mode !== "reset" && <Button type="button" variant="subtle" disabled={pending} onClick={() => resetMode(mode === "register" ? "password" : "register")}>{mode === "register" ? "返回登录" : "使用密码注册"}</Button>}
      {codeEnabled && mode !== "register" && mode !== "reset" && <Button type="button" variant="subtle" disabled={pending} onClick={() => resetMode(mode === "code" ? "password" : "code")}>
        {mode === "code" ? "使用密码" : "使用邮箱验证码"}
      </Button>}
    </div>
  </form>;
}

export function PrivateSignOutButton() {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const running = useRef(false);
  async function signOut() {
    if (running.current) return;
    running.current = true;
    setPending(true);
    setMessage("");
    try {
      await workspaceSession("DELETE");
      window.location.replace(workspacePath("/sign-in"));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "没能确认退出，请稍后再试。");
      running.current = false;
      setPending(false);
    }
  }
  return <div className="stack-sm">
    <Button type="button" variant="subtle" disabled={pending} onClick={() => void signOut()}>{pending ? "正在退出…" : "退出登录"}</Button>
    {message && <p role="alert">{message}</p>}
  </div>;
}
