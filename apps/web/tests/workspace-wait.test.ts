import test from "node:test";
import assert from "node:assert/strict";
import {waitForWorkspace} from "../lib/workspace-wait";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {WorkspaceWait} from "../components/workspace-wait";

test("waiting explains JobLens, the action and expected time without promising a fake progress", () => {
  const signedIn = renderToStaticMarkup(createElement(WorkspaceWait, {signedIn: true}));
  assert.match(signedIn, /登录成功，正在打开 JobLens/);
  assert.match(signedIn, /确认你的求职资料可以正常访问/);
  assert.match(signedIn, /通常需要约 1 分钟/);
  assert.match(signedIn, /准备完成后将自动进入，无需重新登录/);
  assert.match(signedIn, /已等待 0 秒/);
  assert.doesNotMatch(signedIn, /工作台|[0-9]+%/);
  const reconnect = renderToStaticMarkup(createElement(WorkspaceWait));
  assert.match(reconnect, /正在连接 JobLens/);
  assert.doesNotMatch(reconnect, /登录成功/);
});

for (const delay of [5000, 30000, 60000]) {
  test(`workspace wakes after ${delay}ms without repeating commands`, async () => {
    let time = 0, checks = 0;
    const result = await waitForWorkspace({now: () => time, cancelled: () => false,
      sleep: async ms => { time += ms; },
      probe: async timeout => { assert.ok(timeout <= 10000); checks++; return time >= delay ? 204 : 503; }});
    assert.equal(result, "ready");
    assert.ok(checks > 1);
  });
}

test("stops after 90 seconds and never retries on an expired or forbidden session", async () => {
  let time = 0;
  const options = {now: () => time, cancelled: () => false, sleep: async (ms: number) => { time += ms; }};
  assert.equal(await waitForWorkspace({...options, probe: async () => 503}), "timeout");
  assert.equal(time, 90000);
  for (const [status, result] of [[401, "session"], [403, "forbidden"]] as const) {
    let calls = 0;
    assert.equal(await waitForWorkspace({...options, probe: async () => { calls++; return status; }}), result);
    assert.equal(calls, 1);
  }
});

test("a stopped attempt can be followed by a successful manual retry", async () => {
  let time = 0;
  const options = {now: () => time, cancelled: () => false, sleep: async (ms: number) => { time += ms; }};
  assert.equal(await waitForWorkspace({...options, probe: async () => 503}), "timeout");
  assert.equal(await waitForWorkspace({...options, probe: async () => 204}), "ready");
});

test("cancelling a pending probe prevents navigation after it returns", async () => {
  let cancelled = false;
  const result = await waitForWorkspace({now: () => 0, sleep: async () => {}, cancelled: () => cancelled,
    probe: async () => { cancelled = true; return 204; }});
  assert.equal(result, "cancelled");
});
