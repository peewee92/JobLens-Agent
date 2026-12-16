"use client";

import {useEffect, useState} from "react";
import {workspaceFetch, workspacePath} from "@/lib/workspace-path";
import {waitForWorkspace} from "@/lib/workspace-wait";

/** Only polls a read-only session probe. Never repeats a user command. */
export function WorkspaceWait({signedIn = false}: {signedIn?: boolean}) {
  const [attempt, setAttempt] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [state, setState] = useState<"waiting" | "timeout" | "session" | "forbidden">("waiting");
  useEffect(() => {
    let cancelled = false;
    const start = Date.now();
    setState("waiting");
    setElapsed(0);
    const clock = setInterval(() => setElapsed(Math.min(90, Math.floor((Date.now() - start) / 1000))), 1000);
    void waitForWorkspace({
      probe: async timeout => (await workspaceFetch("/api/workspace-session", {cache: "no-store", signal: AbortSignal.timeout(timeout)})).status,
      now: Date.now, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), cancelled: () => cancelled,
    }).then(result => {
      if (cancelled || result === "cancelled") return;
      if (result === "ready") {
        if (signedIn) { window.location.replace(workspacePath("/")); return; }
        // A successful probe must not cause an endless reload if rendering still fails.
        try {
          const key = "jl-workspace-last-reload";
          const previous = Number(sessionStorage.getItem(key) || 0);
          if (Date.now() - previous < 90000) { setState("timeout"); return; }
          sessionStorage.setItem(key, String(Date.now()));
        } catch { setState("timeout"); return; }
        window.location.reload();
      }
      else setState(result);
    });
    return () => { cancelled = true; clearInterval(clock); };
  }, [attempt, signedIn]);
  if (state === "session") return <section className="jl-panel stack-md"><h1>登录已结束</h1><p>请重新登录，已保存的简历和岗位不受影响。</p><a className="button" href={workspacePath("/sign-in")}>前往登录</a></section>;
  if (state === "forbidden") return <section className="jl-panel stack-md"><h1>无法打开你的求职资料</h1><p>暂时无法确认账号对资料的访问权限，请联系维护者。</p><button className="button" onClick={() => setAttempt(x => x + 1)}>重新连接</button></section>;
  if (state === "timeout") return <section className="jl-panel stack-md"><h1>暂时无法打开 JobLens</h1><p>本次连接失败不会清除你已保存的简历和岗位，请稍后重新连接。</p><button className="button" onClick={() => { try { sessionStorage.removeItem("jl-workspace-last-reload"); } catch {} setAttempt(x => x + 1); }}>重新连接</button></section>;
  return <section className="jl-panel stack-md"><div role="status"><h1>{signedIn ? "登录成功，正在打开 JobLens" : "正在连接 JobLens"}</h1><p>正在连接服务，并确认你的求职资料可以正常访问。</p><p>如果服务刚从休眠中恢复，通常需要约 1 分钟，请耐心等待。准备完成后将自动进入，无需重新登录。</p></div><p aria-live="off">已等待 {elapsed} 秒</p></section>;
}
