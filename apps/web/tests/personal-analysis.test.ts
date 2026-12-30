import assert from "node:assert/strict";
import test from "node:test";
import {
  callFailure,
  localRequirementGatewayEnabled,
  MAX_BATCH,
  nextStage,
  priority,
  recoverableDraft,
  shouldStopBatch,
  unchangedSuggestion,
  type Review,
  type Material,
} from "../lib/personal-analysis";
import {cloudIdentityHeaders} from "../lib/cloud-api-identity";

test("a repeated quote is not labeled as a rewrite", () => {
  assert.equal(unchangedSuggestion("使用 Python 开发。", "使用Python开发"), true);
  assert.equal(unchangedSuggestion("使用 Python 开发。", "用 Python 实现报表导出。"), false);
  assert.equal(unchangedSuggestion(undefined, "原文未加载"), false);
});

test("only the current connection's latest completed resume can be restored", () => {
  const receipt = {kind: "profile", status: "completed", actionId: "original", connectionVersion: 3};
  const session = {connected: true, version: 3, recentCalls: [receipt, {...receipt, kind: "test", actionId: "other"}]};
  assert.equal(recoverableDraft(session), "original");
  assert.equal(recoverableDraft({...session, connected: false}), null);
  assert.equal(recoverableDraft({...session, version: 4}), null);
  for (const status of ["failed", "uncertain", "running"]) {
    assert.equal(recoverableDraft({...session, recentCalls: [receipt, {...receipt, status}]}), null);
  }
});

test("only missing stages need a call and reviewed facts are required before matching", () => {
  const row: Review = {
    jobId: "one",
    title: "工程师",
    description: "岗位原文",
    confirmed: false,
    review: null,
    match: null,
    materials: [],
    latestRequest: null,
    preparationPlan: null,
  };
  assert.equal(MAX_BATCH, 5);
  assert.equal(nextStage(row), "requirement");
  row.review = {extractionId: "e", requirements: ["要求"], inputHash: "x", factsDigest: "y"};
  assert.equal(nextStage(row), "confirm");
  row.confirmed = true;
  assert.equal(nextStage(row), "semantic");
  row.match = {
    reportId: "current",
    model: "m",
    recommendation: "blocked",
    preferences: [{status: "missing", reason: "城市不符"}],
    items: [],
  };
  assert.match(priority(row.match), /城市不符/);
  row.materials = [{reportId: "old"} as Material];
  assert.equal(nextStage(row), "preparation");
  row.materials.push({reportId: "current"} as Material);
  assert.equal(nextStage(row), "done");
});

test("failed and uncertain requests never imply success or an automatic retry", () => {
  const record = {actionId: "a", model: "m", attempts: 1, status: "failed", responseStatus: null};
  assert.match(callFailure({...record, status: "uncertain"}), /查询原请求/);
  assert.match(callFailure({...record, responseStatus: 401}), /重新配置/);
  assert.match(callFailure({...record, responseStatus: 402}), /余额不足/);
  assert.match(callFailure({...record, responseStatus: 404}), /不兼容/);
  assert.match(callFailure({...record, responseStatus: 200, errorCode: "semantic_output_not_grounded"}),
    /未保存新报告.*可能已计费.*没有自动重试/);
  assert.match(callFailure(record), /核对/);
});

test("trusted gateway error matrix, zero-dispatch wording, and safe fallback", () => {
  const base = {actionId: "gw-1", model: "joblens-local-mock", attempts: 1, status: "failed"};
  // All 429 reasons with explicit zero dispatch and retry hint.
  assert.match(callFailure({...base, responseStatus: 429, gatewayReason: "global", gatewayAttempts: 0, retryAfterSeconds: 12}), /全站.*未调用模型.*12 秒.*不会自动重发/);
  assert.match(callFailure({...base, responseStatus: 429, gatewayReason: "ip", gatewayAttempts: 0}), /当前来源.*未调用模型/);
  assert.match(callFailure({...base, responseStatus: 429, gatewayReason: "rpm", gatewayAttempts: 0, retryAfterSeconds: 0}), /分钟限流.*未调用模型.*0 秒/);
  assert.match(callFailure({...base, responseStatus: 429, gatewayReason: "daily_quota", gatewayAttempts: 0}), /下一个 UTC 日.*未调用模型/);
  assert.match(callFailure({...base, responseStatus: 429, gatewayReason: "concurrency", gatewayAttempts: 0}), /并发名额已满.*未调用模型/);
  assert.match(callFailure({...base, responseStatus: 429, gatewayReason: "queue_full", gatewayAttempts: 0}), /队列已满.*未调用模型/);
  assert.match(callFailure({...base, responseStatus: 429, gatewayReason: "queue_timeout", gatewayAttempts: 0}), /排队等待超时.*未调用模型/);
  // Unknown future reason safely falls back without leaking raw string.
  const unknown = callFailure({...base, responseStatus: 429, gatewayReason: "future_policy", gatewayAttempts: 0, retryAfterSeconds: -5});
  assert.match(unknown, /模型限流或额度不足.*未调用模型/);
  assert.doesNotMatch(unknown, /future_policy|-5/);
  // 402 distinguishes gateway credits from provider balance.
  assert.match(callFailure({...base, responseStatus: 402, gatewayReason: "insufficient_credits", gatewayAttempts: 0}), /网关积分不足.*供应商.*未调用模型/);
  // 503 circuit_open vs generic dependency outage (must NOT promise zero dispatch without gatewayAttempts === 0).
  assert.match(callFailure({...base, responseStatus: 503, gatewayReason: "circuit_open", gatewayAttempts: 0}), /熔断保护.*未调用模型/);
  const outage = callFailure({...base, responseStatus: 503, gatewayReason: "service_unavailable", gatewayAttempts: null});
  assert.match(outage, /无法确认是否已派发.*查询原回执/);
  assert.doesNotMatch(outage, /未调用模型/);
  // Legacy receipt without gateway fields remains safe.
  assert.match(callFailure({...base, responseStatus: 429}), /模型限流或额度不足/);
  assert.doesNotMatch(callFailure({...base, responseStatus: 429}), /未调用模型/);
  // Illegal retryAfterSeconds is ignored.
  assert.doesNotMatch(callFailure({...base, responseStatus: 429, gatewayReason: "rpm", retryAfterSeconds: 999999}), /999999/);
});

test("the API signature covers the model connection of this login", () => {
  const signed = (session: string) =>
    cloudIdentityHeaders("s".repeat(40), "one", "GET", "/api/v1/ai/connection", 1000, session);
  assert.notEqual(
    signed("1".repeat(64))["X-Joblens-Workspace-Signature"],
    signed("2".repeat(64))["X-Joblens-Workspace-Signature"],
  );
});

test("F5F-02 local requirement gateway flag matches all four combinations", () => {
  assert.equal(localRequirementGatewayEnabled(true, {JOBLENS_LOCAL_PRODUCT: "1", JOBLENS_LOCAL_REQUIREMENT_GATEWAY: "1"}), true);
  assert.equal(localRequirementGatewayEnabled(true, {JOBLENS_LOCAL_PRODUCT: "1", JOBLENS_LOCAL_REQUIREMENT_GATEWAY: "0"}), false);
  assert.equal(localRequirementGatewayEnabled(true, {JOBLENS_LOCAL_PRODUCT: "0", JOBLENS_LOCAL_REQUIREMENT_GATEWAY: "1"}), false);
  assert.equal(localRequirementGatewayEnabled(true, {}), false);
  assert.equal(localRequirementGatewayEnabled(false, {JOBLENS_LOCAL_PRODUCT: "1", JOBLENS_LOCAL_REQUIREMENT_GATEWAY: "1"}), false);
});

test("F5F-01 batch stop covers 401/402/403/429, circuit_open, and all 503 responses", () => {
  for (const responseStatus of [401, 402, 403, 429, 503]) {
    assert.equal(shouldStopBatch({responseStatus, gatewayReason: null}), true, `status ${responseStatus}`);
  }
  assert.equal(shouldStopBatch({responseStatus: 503, gatewayReason: "service_unavailable"}), true);
  assert.equal(shouldStopBatch({responseStatus: 503, gatewayReason: "future_503_reason"}), true);
  assert.equal(shouldStopBatch({responseStatus: 503, gatewayReason: "circuit_open"}), true);
  assert.equal(shouldStopBatch({responseStatus: 502, gatewayReason: "circuit_open"}), true);
  assert.equal(shouldStopBatch({responseStatus: 502, gatewayReason: null}), false);
  assert.equal(shouldStopBatch({responseStatus: 400, gatewayReason: null}), false);
  assert.equal(shouldStopBatch({responseStatus: null, gatewayReason: null}), false);
});

test("F5F-03 503 wording matrix avoids contradictions across attempts=0/1/null/missing", () => {
  const base = {actionId: "gw-503", model: "joblens-local-mock", attempts: 1, status: "failed", responseStatus: 503};
  for (const reason of ["service_unavailable", "circuit_open", "future_503_reason", null, undefined]) {
    const r0 = callFailure({...base, gatewayReason: reason, gatewayAttempts: 0, retryAfterSeconds: 9});
    assert.match(r0, /未调用模型/);
    assert.doesNotMatch(r0, /无法确认是否已派发/);
    assert.match(r0, /9 秒.*不会自动重发/);
    if (reason === "circuit_open") {
      assert.match(r0, /未产生预扣/);
    } else {
      assert.doesNotMatch(r0, /未产生预扣/);
      assert.match(r0, /流水/);
    }

    const r1 = callFailure({...base, gatewayReason: reason, gatewayAttempts: 1, retryAfterSeconds: 5});
    assert.match(r1, /已有派发尝试/);
    assert.doesNotMatch(r1, /未调用模型|未产生预扣|退款已完成/);
    assert.match(r1, /5 秒.*不会自动重发/);

    for (const ga of [null, undefined]) {
      const rx = callFailure({...base, gatewayReason: reason, gatewayAttempts: ga, retryAfterSeconds: 7});
      assert.match(rx, /无法确认是否已派发/);
      assert.doesNotMatch(rx, /未调用模型|未产生预扣/);
      assert.match(rx, /7 秒.*不会自动重发/);
    }
  }
});

test("direct HTTP errors stop a batch even without a gateway reason", () => {
  for (const responseStatus of [401, 402, 403, 429, 503]) {
    assert.equal(shouldStopBatch({responseStatus}), true);
  }
  assert.equal(shouldStopBatch({responseStatus: 422}), false);
});

test("a gateway timeout in a failed receipt stops the remaining batch", () => {
  assert.equal(shouldStopBatch({responseStatus: 408}), true);
  const message = callFailure({actionId: "timeout", model: "mock", attempts: 1, status: "failed", responseStatus: 408});
  assert.match(message, /超时.*回执/);
  assert.doesNotMatch(message, /未产生预扣|已退款|未调用模型/);
});

test("only a gateway 502 identifying an upstream timeout stops this batch", () => {
  const failure = {responseStatus: 502, gatewayReason: "upstream_timeout"};
  assert.equal(shouldStopBatch(failure), true);
  assert.equal(shouldStopBatch({...failure, gatewayReason: "other"}), false);
  assert.equal(shouldStopBatch({...failure, responseStatus: 422}), false);
  assert.match(callFailure({...failure, actionId: "late", model: "mock", attempts: 1, status: "failed"}), /请求超时/);
});
