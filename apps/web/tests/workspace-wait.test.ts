import test from "node:test";
import assert from "node:assert/strict";
import {waitForWorkspace} from "../lib/workspace-wait";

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
