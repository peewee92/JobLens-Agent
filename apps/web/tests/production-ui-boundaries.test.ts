import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const source = (relative: string) => fs.readFileSync(path.join(process.cwd(), relative), "utf8");

test("personal job and resume actions keep space for adjacent panels and feedback", () => {
  const css = source("app/design.css");
  assert.match(source("app/jobs/page.tsx"), /jl-inline jl-job-add/);
  assert.match(css, /\.jl-job-add[^{]*\{[^}]*margin-block:[^}]*--jl-space-6/);
  assert.match(css, /details\[open\] > summary \{[^}]*margin-block-end:[^}]*--jl-space-4/);
  const resume = source("components/resume-proposal-panel.tsx");
  assert.match(resume, /proposal-panel stack-md/);
  assert.match(resume, /proposal-file-form stack-sm/);
  assert.match(resume, /<form className="stack-sm"[^>]*onSubmit=\{propose\}/);
  assert.match(css, /\.stack-sm[^{}]*\{[^}]*display: grid/);
});

test("personal ranking uses saved reports without offline execution controls", () => {
  const ranking = source("app/recommendations/page.tsx");
  assert.match(ranking, /!personal && <RecommendationRefresh/);
  assert.match(ranking, /if \(!personal\) coverage = await fetchRecommendationCoverage/);
  assert.match(ranking, /按已保存的匹配报告排序，不调用模型/);
});

test("production navigation stays on product routes, not review surfaces", () => {
  const routes = fs.readdirSync(path.join(process.cwd(), "app"), {recursive: true}).map(String);
  assert.ok(!routes.some(name => /(?:^|\/)(states|design)(?:\/|$)|prototype/.test(name)));
  assert.doesNotMatch(source("app/layout.tsx"), /状态地图|组件样例|页面地图|审稿选项|prepare-v3\.html/);
});

test("original preview displays only the existing read-only description", () => {
  const adapter = source("app/api/jobs/[id]/original/route.ts");
  assert.match(adapter, /export async function GET/);
  assert.doesNotMatch(adapter, /export async function (POST|PUT|PATCH|DELETE)/);
  assert.match(adapter, /Response\.json\(\{description: job\.description\}/);
});

test("paid test and resume recovery query their saved receipt instead of resending", () => {
  assert.match(source("components/model-connection.tsx"), /fetch\(`\/api\/byok\/profile-calls\/\$\{encodeURIComponent\(action\)\}`/);
  const recovery = source("components/resume-proposal-panel.tsx").split("async function checkResult(")[1].split("async function proposeFile(")[0];
  assert.match(recovery, /^action = pendingAction/);
  assert.match(recovery, /workspaceFetch\(`\/api\/\$\{personal \? "ai" : "byok"\}\/profile-calls\/\$\{encodeURIComponent\(action\)\}`/);
  assert.doesNotMatch(recovery, /POST|executePlan|propose\(/);
  assert.match(source("components/resume-proposal-panel.tsx"), /acknowledgedPriorRequestId/);
  assert.match(source("lib/backend.ts"), /reading && !init\?\.signal \? AbortSignal\.timeout/);
});
