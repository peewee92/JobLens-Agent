import assert from "node:assert/strict";
import test from "node:test";
import {callFailure, MAX_BATCH, nextStage, priority, recoverableDraft, unchangedSuggestion, type Review, type Material} from "../lib/personal-analysis";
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

test("the API signature covers the model connection of this login", () => {
  const signed = (session: string) =>
    cloudIdentityHeaders("s".repeat(40), "one", "GET", "/api/v1/ai/connection", 1000, session);
  assert.notEqual(
    signed("1".repeat(64))["X-Joblens-Workspace-Signature"],
    signed("2".repeat(64))["X-Joblens-Workspace-Signature"],
  );
});
