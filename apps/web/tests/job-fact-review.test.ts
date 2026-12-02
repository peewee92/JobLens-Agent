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

test("written findings require a written source and a quote containing the actual term", () => {
  const when = new Date("2026-12-02T10:00:00Z");
  const company = "BOSS 原页公司信息｜北京软通动力云计算科技服务有限公司";
  const ad = "BOSS 岗位原页标题｜【远程】AI 产品经理（数据决策方向）";
  const shortTerm = "仅试用期可远程办公";
  const contract = "劳动合同甲方（用人单位）：示例测试公司";
  const remote = "合同有效期内可远程办公，试用期后继续有效，每月到岗一次";
  assert.equal(makeJobFactReview("employer", "written", company, when), null);
  assert.equal(makeJobFactReview("remote", "written", ad, when), null);
  assert.equal(makeJobFactReview("employer", "written", company, when, "recruiter"), null);
  assert.equal(makeJobFactReview("remote", "written", ad, when, "recruiter"), null);
  assert.equal(makeJobFactReview("remote", "written", shortTerm, when, "recruiter"), null);
  assert.equal(makeJobFactReview("remote", "written", "远程办公仅限试用期，转正后需现场办公", when, "recruiter"), null);
  assert.equal(makeJobFactReview("remote", "written", "长期不允许远程办公", when, "offer"), null);
  assert.equal(makeJobFactReview("remote", "written", remote, when), null);
  const signer = makeJobFactReview("employer", "written", contract, when, "contract")!;
  const arrangement = makeJobFactReview("remote", "written", remote, when, "offer")!;
  assert.equal(signer.writtenSource, "contract");
  assert.equal(arrangement.writtenSource, "offer");
  assert.deepEqual(readJobFactReview("remote", JSON.stringify(arrangement)), arrangement);
  assert.equal(readJobFactReview("employer", JSON.stringify({outcome:"written",excerpt:company,observedAt:when}))?.outcome, "unknown");
  assert.equal(readJobFactReview("remote", JSON.stringify({outcome:"written",excerpt:ad,observedAt:when}))?.excerpt, ad);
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

test("job details enable browser-only notes for local and signed-in workspaces, not the public demo", () => {
  const page = readFileSync("app/jobs/[id]/page.tsx", "utf8");
  const panel = readFileSync("components/job-fact-review-panel.tsx", "utf8");
  assert.match(page, /const showFactReview = !publicDemoEnabled\(\) && \(localProduct \|\| isPrivateWorkspaceBuild\(\)\)/);
  assert.ok(page.indexOf("job = await fetchJobDetail(id)") < page.indexOf("const showFactReview"));
  assert.match(page, /showFactReview && <JobFactReviewPanel/);
  assert.match(page, /const canChangeAvailability = !publicDemoEnabled\(\)/);
  assert.match(page, /canChangeAvailability && <div id="job-consideration"/);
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
