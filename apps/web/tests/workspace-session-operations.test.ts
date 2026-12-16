import assert from "node:assert/strict";
import test from "node:test";
import {executeWorkspaceSignIn, type WorkspaceAuthOperations} from "../lib/workspace-session-operations";

const email = "person@example.test";
function fake(error: {status?: number; code?: string} | null = null) {
  const calls: unknown[][] = [];
  const record = (name: string) => async (...args: string[]) => { calls.push([name, ...args]); return {error}; };
  const auth: WorkspaceAuthOperations = {sendCode: record("send"), signUp: record("register"), signIn: record("password"),
    verifyEmail: record("verify"), signInCode: record("code"), resetPassword: record("reset")};
  return {auth, calls};
}

test("registration, verification, password and code login each use the expected single provider call", async () => {
  const {auth, calls} = fake();
  for (const [input, status] of [
    [{mode: "sign-up", email, password: "12345678"}, 202],
    [{mode: "verify-email", email, code: "000123"}, 202],
    [{mode: "password", email, password: "12345678"}, 204],
    [{mode: "send-code", email}, 202],
    [{mode: "verify-code", email, code: "000123"}, 204],
    [{mode: "send-reset", email}, 202],
    [{mode: "reset-password", email, code: "001234", password: "12345678"}, 202],
  ] as const) assert.equal((await executeWorkspaceSignIn(input, true, new Set(), auth)).status, status);
  assert.deepEqual(calls.map(call => call[0]), ["register", "verify", "password", "send", "code", "send", "reset"]);
  assert.deepEqual(calls[3], ["send", email, "sign-in"]);
  assert.deepEqual(calls[5], ["send", email, "forget-password"]);
});

test("invitation mode never sends to an unknown recipient or permits registration", async () => {
  const {auth, calls} = fake();
  assert.equal((await executeWorkspaceSignIn({mode: "send-code", email}, false, new Set(), auth)).status, 202);
  assert.equal((await executeWorkspaceSignIn({mode: "verify-code", email, code: "123456"}, false, new Set(), auth)).status, 401);
  assert.equal((await executeWorkspaceSignIn({mode: "sign-up", email, password: "12345678"}, false, new Set(), auth)).status, 403);
  assert.deepEqual(calls, []);
});

test("provider failures do not turn into success or trigger retries", async () => {
  for (const [status, expected] of [[429, 429], [503, 503]] as const) {
    const {auth, calls} = fake({status});
    const result = await executeWorkspaceSignIn({mode: "send-code", email}, true, new Set(), auth);
    assert.equal(result.status, expected);
    assert.match(result.message ?? "", /使用密码登录/);
    assert.equal(calls.length, 1);
  }
  const {auth} = fake({status: 400});
  assert.equal((await executeWorkspaceSignIn({mode: "reset-password", email, code: "123456", password: "12345678"}, true, new Set(), auth)).status, 401);
  assert.equal((await executeWorkspaceSignIn({mode: "sign-up", email, password: "12345678"}, true, new Set(), auth)).status, 503);
  const duplicate = fake({status: 422, code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"});
  assert.equal((await executeWorkspaceSignIn({mode: "sign-up", email, password: "12345678"}, true, new Set(), duplicate.auth)).status, 202);
});

test("password registration never sends email and does not reveal whether an account exists", async () => {
  const fresh = fake();
  const existing = fake({status: 422, code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"});
  const input = {mode: "sign-up", email, password: "12345678"} as const;
  const result = await executeWorkspaceSignIn(input, true, new Set(), fresh.auth);
  assert.deepEqual(result, await executeWorkspaceSignIn(input, true, new Set(), existing.auth));
  assert.match(result.message ?? "", /密码登录/);
  assert.doesNotMatch(result.message ?? "", /验证码/);
  assert.deepEqual(fresh.calls.map(call => call[0]), ["register"]);
  assert.deepEqual(existing.calls.map(call => call[0]), ["register"]);
  const normalized = fake({status: 422, code: "validation_failed"});
  assert.deepEqual(result, await executeWorkspaceSignIn(input, true, new Set(), normalized.auth));
});
