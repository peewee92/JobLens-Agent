import assert from "node:assert/strict";
import test from "node:test";
import {groupRecommendationItems, rankRecommendationCandidates, recommendationGroups} from "../lib/match-report";
import type {MatchRecommendation} from "../lib/contracts";

function items(...recommendations: MatchRecommendation[]) {
  return recommendations.map((recommendation, i) => ({report: {reportId: `report_${i}`, recommendation}}));
}

test("every report appears once in its evidence-based group; input order is retained", () => {
  const input = items("strong", "good", "stretch", "low", "blocked");
  const grouped = groupRecommendationItems(input);
  assert.deepEqual(grouped.priority, input.slice(0, 2));
  assert.deepEqual(grouped.challenge, [input[2]]);
  assert.deepEqual(grouped.insufficient, [input[3]]);
  assert.deepEqual(grouped.blocked, [input[4]]);
  assert.equal(Object.values(grouped).flat().length, input.length);
  assert.deepEqual(input.map(x => x.report.recommendation), ["strong", "good", "stretch", "low", "blocked"]);
});

test("only evidence-based candidates count, without padding or a three-job cutoff", () => {
  assert.equal(rankRecommendationCandidates(items("low", "blocked")).size, 0);
  const input = items("good", "low", "blocked");
  assert.deepEqual([...rankRecommendationCandidates(input)], [["report_0", 1]]);
  const mixed = items("strong", ...Array<MatchRecommendation>(35).fill("good"), "stretch", "stretch", "low", "blocked");
  const ranks = rankRecommendationCandidates(mixed);
  assert.equal(ranks.size, 38);
  assert.deepEqual([...ranks], mixed.slice(0, 38).map(({report}, index) => [report.reportId, index + 1]));
});

test("challenge-only suggestions remain explicitly challenge, not promoted to priority", () => {
  const input = items("stretch", "low");
  const groups = groupRecommendationItems(input);
  assert.equal(groups.priority.length, 0);
  assert.deepEqual([...rankRecommendationCandidates(input)], [["report_0", 1]]);
  assert.match(recommendationGroups.challenge.label, /挑战／待核实/);
  assert.match(recommendationGroups.challenge.description, /不代表所有条件已经满足/);
});

test("priority candidates are numbered before challenge even if a challenge appears first", () => {
  assert.deepEqual([...rankRecommendationCandidates(items("stretch", "strong", "good", "low"))], [
    ["report_1", 1], ["report_2", 2], ["report_0", 3],
  ]);
});

import {targetSelectionBlockMessage} from "../lib/career-agent-run";

test("insufficient evidence and missing reports have different actionable messages after reload", () => {
  assert.match(targetSelectionBlockMessage("target_evidence_insufficient")!, /证据不足.*无法提出可靠目标/);
  assert.match(targetSelectionBlockMessage("target_evidence_insufficient")!, /核实资料或查看岗位要求/);
  assert.match(targetSelectionBlockMessage("match_not_ready")!, /必要时生成或更新匹配结果/);
  assert.equal(targetSelectionBlockMessage("completed"), null);
});

import {userFacingErrorCode} from "../lib/user-facing-errors";

test("runtime persistence failures point to repair or re-read without deleting history or restarting", () => {
  assert.match(userFacingErrorCode("career_agent_storage_not_ready", "failed"), /副本验证数据库升级/);
  assert.match(userFacingErrorCode("career_agent_state_conflict", "failed"), /重新读取运行状态/);
});

test("save failure does not claim another request updated the run", () => {
  const message = userFacingErrorCode("career_agent_save_failed", "failed");
  assert.match(message, /回滚/);
  assert.match(message, /继续分析/);
  assert.doesNotMatch(message, /其他请求更新/);
});
