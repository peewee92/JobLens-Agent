import {strict as assert} from "node:assert";
import {readFileSync} from "node:fs";
import test from "node:test";
import {
  hiringObservationNeedsRecheck, jobFactOutcomeLabel, jobFactStorageKey,
  makeJobFactReview, readJobFactReview,
} from "../lib/job-fact-review";

test("only explicit, non-contradictory source status can be recorded as open or closed", () => {
  assert.equal(makeJobFactReview("hiring", "open", "BOSS 原页｜立即沟通"), null);
  assert.equal(makeJobFactReview("hiring", "open", "该职位不是招聘中"), null);
  assert.equal(makeJobFactReview("hiring", "open", "BOSS 原页状态栏｜职位已关闭"), null);
  assert.equal(makeJobFactReview("hiring", "unknown", "网页可打开，可见立即沟通")?.outcome, "unknown");
  assert.equal(makeJobFactReview("hiring", "open", "BOSS 原页状态栏｜招聘中")?.outcome, "open");
  assert.equal(makeJobFactReview("hiring", "closed", "BOSS 原页状态栏｜职位已关闭")?.outcome, "closed");
});

test("publisher and remote ad remain distinct from written terms", () => {
  assert.equal(makeJobFactReview("employer", "written", "  "), null);
  assert.equal(makeJobFactReview("remote", "written", "x".repeat(401)), null);
  assert.equal(makeJobFactReview("remote", "open", "招聘中"), null);
  assert.match(jobFactOutcomeLabel("employer", "publisher"), /仅有发布方/);
  assert.match(jobFactOutcomeLabel("remote", "advertised"), /长期条件待核实/);
});

test("history survives reload, source revisions separate records and hiring can become stale", () => {
  const when = new Date("2026-01-01T10:00:00Z");
  const note = makeJobFactReview("hiring", "closed", "职位已关闭", when)!;
  assert.deepEqual(readJobFactReview("hiring", JSON.stringify(note)), note);
  assert.equal(readJobFactReview("employer", JSON.stringify(note)), null);
  assert.equal(readJobFactReview("hiring", '{"outcome":"closed","excerpt":"职位已关闭","observedAt":"?"}'), null);
  assert.equal(hiringObservationNeedsRecheck(note, when.getTime()), false);
  assert.equal(hiringObservationNeedsRecheck(note, when.getTime() + 48 * 3600_000), true);
  const storageKey = jobFactStorageKey("job_1", "https://example.test/a", "hiring");
  assert.notEqual(storageKey, jobFactStorageKey("job_1", "https://example.test/b", "hiring"));
  assert.notEqual(storageKey, jobFactStorageKey("job_1", "https://example.test/a", "employer"));
});

test("job details enable the browser-only notes in local mode, separately from consideration", () => {
  const page = readFileSync("app/jobs/[id]/page.tsx", "utf8");
  const panel = readFileSync("components/job-fact-review-panel.tsx", "utf8");
  assert.match(page, /const showFactReview = localProduct && !publicDemoEnabled\(\)/);
  assert.match(page, /showFactReview && <JobFactReviewPanel/);
  assert.match(panel, /localStorage\.setItem/);
  assert.doesNotMatch(panel, /fetch\(|userMarkedInactive/);
  assert.match(panel, /href="#job-consideration"/);
});

test("a confirmed consideration change reloads only the same job document", () => {
  const control = readFileSync("components/job-availability-control.tsx", "utf8");
  assert.match(control, /result\.availabilityRevision <= revision/);
  assert.match(control, /jobDocumentRoute\(window\.location\) === startedOn\) window\.location\.reload\(\)/);
  assert.doesNotMatch(control, /router\.refresh/);
});
