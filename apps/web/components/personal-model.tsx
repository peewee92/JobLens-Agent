"use client";
import {useEffect, useRef, useState, type FormEvent} from "react";
import {workspaceFetch} from "@/lib/workspace-path";
import type {PersonalSession} from "@/lib/personal-analysis";
import {Button} from "./ui/button";

export async function connection(): Promise<PersonalSession> {
  const response = await workspaceFetch("/api/ai/connection", {cache: "no-store"});
  if (!response.ok) throw new Error("暂时读不到连接状态，请刷新后重试。");
  return response.json();
}

export function ModelDialog({onClose, onSaved}: {onClose: () => void; onSaved: () => void}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const field = (key: string) => String(data.get(key) || "").trim();
    setBusy(true);
    setError("");
    try {
      const response = await workspaceFetch("/api/ai/connection", {
        method: "PUT",
        headers: {"Content-Type": "application/json"},
        body: JSON.stringify({
          apiKey: field("apiKey"),
          baseUrl: field("baseUrl"),
          model: field("model"),
          apiStyle: field("apiStyle"),
          enableThinking: field("thinking") === "" ? null : field("thinking") === "yes",
        }),
      });
      if (!response.ok) {
        const {error} = await response.json().catch(() => ({}));
        setError(
          ["model_address_invalid", "model_protocol_invalid", "model_busy"].includes(error?.code)
            ? error.message
            : response.status === 422
              ? "请填写完整的模型名称、服务地址和密钥。保存时不验证密钥。"
              : "暂时无法保存连接，请确认登录状态，或等待正在运行的分析结束。",
        );
        return;
      }
      ref.current?.close();
      onSaved();
    } catch {
      setError("无法确认是否连接成功，请先查看模型设置。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={ref}
      aria-labelledby="jl-connect-title"
      className="jl-ai-modal"
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else onClose();
      }}
    >
      <form method="post" className="stack-md" onSubmit={save} autoComplete="off">
        <h2 id="jl-connect-title">连接你的 AI 模型</h2>
        <p>使用你自己的模型账户。保存连接不收费，只有你确认分析后才会向所选服务发送资料。</p>
        <div className="jl-inline">
          <Button type="button" variant="secondary" onClick={event => {
            const form = event.currentTarget.form!;
            const fields = form.elements;
            const url = fields.namedItem("baseUrl") as HTMLInputElement;
            const key = fields.namedItem("apiKey") as HTMLInputElement;
            if (!/^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(url.value)) key.value = "";
            url.value = "https://api.deepseek.com";
            (fields.namedItem("model") as HTMLInputElement).value = "deepseek-flash";
            (fields.namedItem("apiStyle") as HTMLSelectElement).value = "chat_completions";
            (fields.namedItem("thinking") as HTMLSelectElement).value = "no";
            setError("");
            key.focus();
          }}>填入 DeepSeek 官方配置</Button>
          <small>默认关闭思考模式，密钥请自行输入。</small>
        </div>
        <label className="field">
          模型服务地址（Base URL）
          <input
            name="baseUrl"
            type="url"
            placeholder="https://api.openai.com/v1"
            required
            maxLength={1024}
            pattern="https://.+"
          />
        </label>
        <label className="field">
          模型名称
          <input name="model" placeholder="填写服务商提供的模型名称" required maxLength={160} />
        </label>
        <label className="field">
          API Key
          <input type="password" autoComplete="off" name="apiKey" required maxLength={4096} />
        </label>
        <details>
          <summary>高级设置</summary>
          <label className="field">
            请求协议
            <select name="apiStyle">
              <option value="chat_completions">Chat Completions</option>
              <option value="responses">Responses</option>
            </select>
          </label>
          <label className="field">
            思考模式
            <select name="thinking">
              <option value="">默认（DeepSeek 关闭）</option>
              <option value="no">关闭</option>
              <option value="yes">开启</option>
            </select>
          </label>
        </details>
        <p className="muted-copy">
          密钥仅保留在本次连接的服务器内存中，断开、退出、连接过期或服务重启后需要重填。
        </p>
        {error && <p role="alert">{error}</p>}
        <div className="jl-inline">
          <Button type="submit" disabled={busy}>
            {busy ? "正在保存…" : "保存并继续"}
          </Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
            稍后配置
          </Button>
        </div>
      </form>
    </dialog>
  );
}

export function PersonalSettings() {
  const [status, setStatus] = useState<Pick<PersonalSession, "connection" | "connected">>();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  async function read() {
    try {
      setStatus(await connection());
      setMessage("");
    } catch {
      setMessage("无法读取模型设置，请刷新重试。");
    }
  }
  useEffect(() => {
    void read();
  }, []);
  async function disconnect() {
    try {
      if (!(await workspaceFetch("/api/ai/connection", {method: "DELETE"})).ok) throw new Error();
      setStatus({connected: false});
      setMessage("连接已断开，已保存的资料与分析均保留。");
    } catch {
      setMessage("未能确认断开，请等待正在进行的请求结束，再刷新核对。");
    }
  }
  return (
    <section className="jl-panel stack-md">
      <p className="jl-kicker">账号设置</p>
      <h1>我的 AI 模型</h1>
      <p>解析简历、提取岗位要求、个性化匹配和准备材料会使用你的模型。导入、筛选和查看已保存结果不调用模型。</p>
      {status && (
        <div className="jl-callout">
          <strong>{status.connected ? "当前连接 · " + status.connection?.model : "还没有连接模型"}</strong>
          {status.connected && <p>{status.connection?.baseUrl}</p>}
        </div>
      )}
      <p className="muted-copy">
        连接保存不验证余额或密钥有效性。闲置 30 分钟或连接满 2 小时后失效，历史结果仍可查看。
      </p>
      <div className="jl-inline">
        <Button onClick={() => setOpen(true)}>{status?.connected ? "更换模型" : "连接我的模型"}</Button>
        {status?.connected && (
          <Button variant="secondary" onClick={disconnect}>
            断开连接
          </Button>
        )}
      </div>
      {message && <p role="status">{message}</p>}
      {open && (
        <ModelDialog
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            void read();
          }}
        />
      )}
    </section>
  );
}
