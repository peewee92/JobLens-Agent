const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const context = vm.createContext({ URL, console, __BOSS_JOB_FILTER_TEST__: true });
for (const file of ['lib.js', 'runner.js', 'content.js']) {
  vm.runInContext(fs.readFileSync(require.resolve('../' + file), 'utf8'), context, { filename: file });
}
const lib = context.BossJobFilterLib;
const runner = context.BossAiRunnerInternals;
const map = order => Object.fromEntries([...lib.PUA_DIGITS].map((char, index) => [char, order[index]]));
const encode = (text, order) => text.replace(/\d/g, digit => lib.PUA_DIGITS[order.indexOf(digit)]);
const decoded = value => {
  const { minK, maxK, months } = lib.parseSalary(value);
  return [minK, maxK, months];
};
const primary = (text, digitMap) => [{ source: 'selector:.job-salary', text, digitMap }];
const standard = '0123456789';
const rotated = '1250436879'; // E032=2, E034=0, E039=7
const config = { minSalaryK: 14, detailMode: 'matched', detailLimit: 2, remotePolicy: 'cardOrDetail', scope: '武汉' };
const job = (name, salary = {}) => ({
  url: `https://www.zhipin.com/job_detail/${name.padEnd(8, 'x')}.html`,
  title: 'AI 应用开发工程师', scopeType: 'city', scope: '武汉', cityName: '武汉', ...salary
});

test('a loading font is not mistaken for a verified font or a cached digit map', () => {
  const node = {};
  context.document = { fonts: { status: 'loading' } };
  const cache = new Map([['prior font', map(standard)]]);
  assert.equal(context.BossAiContentInternals.readSalaryDigitMap(node, cache), null);
});

test('nine salary bug examples use independent per-font maps, never the previous card map', () => {
  const examples = [
    ['11-20K', 11, 20, null],
    ['15-25K·14薪', 15, 25, 14],
    ['18-28K', 18, 28, null],
    ['15-30K', 15, 30, null],
    ['25-35K', 25, 35, null],
    ['11-22K', 11, 22, null],
    ['15-25K', 15, 25, null],
    ['7-20K', 7, 20, null, rotated],
    ['15-30K·14薪', 15, 30, 14]
  ];
  assert.equal(encode('7-20K', rotated), '\uE039-\uE032\uE034K');
  assert.equal(encode('11-20K', standard), '\uE032\uE032-\uE033\uE031K');
  for (const [salary, min, max, months, order = standard] of examples) {
    const result = lib.resolveSalaryEvidence(primary(encode(salary, order), map(order)));
    assert.equal(result.salary, salary);
    assert.deepEqual(decoded(result.salary), [min, max, months]);
    assert.equal(result.salaryFontMaps[0], order);
  }
});

test('an absent, partial or non-bijective map and malformed salary cannot pass the gate', () => {
  for (const digitMap of [undefined, { '\uE032': '1' }, map('0220456779')]) {
    const evidence = lib.resolveSalaryEvidence(primary(encode('18-28K', standard), digitMap));
    assert.equal(evidence.salaryDecodeFailed, true);
    assert.deepEqual(decoded(evidence.salary), [null, null, null]);
    const input = job('unknown', { ...evidence, rawText: 'AI工程师 27-27K', salaryMinK: 27, salaryMaxK: 27 });
    const result = runner.classify(input, config);
    assert.equal(result.keep, false);
    assert.equal(result.job.salaryMinK, null);
  }
  for (const input of ['25-00K', '25-05K', '22-20K', '70-200K', '0-20K', '0.9K', '18-28K·0薪',
    '18-28K·31薪', '15K-未知', '20-\uE8000K', '某职位 18-28K', '18-28K / 另有说明']) {
    assert.deepEqual(decoded(input), [null, null, null], input);
  }
  for (const [input, result] of [
    ['25-25K', [25, 25, null]], ['20K', [20, 20, null]], ['15K以上', [15, null, null]],
    ['１４－３０Ｋ·１４薪', [14, 30, 14]], ['20-40万/年', [16.67, 33.33, null]],
    ['14,000-22,000元/月', [14, 22, null]]
  ]) assert.deepEqual(decoded(input), result, input);
  for (const [input, type] of [['面议', 'negotiable'], ['300-500元/天', 'daily'], ['80-90元/小时', 'hourly']]) {
    assert.equal(lib.parseSalary(input).type, type);
  }
  assert.equal(runner.classify(job('noraw', { rawText: 'AI工程师 50-75K', detailSalary: '50-75K' }), config).keep, false);
  assert.equal(runner.classify(job('minbelow', { salary: '11-20K' }), config).keep, false);
  assert.equal(runner.classify(job('minexact', { salary: '14-20K' }), config).keep, true);
});

test('use only explicit independent text and surface disagreements with verified glyphs', () => {
  const token = encode('7-20K', rotated);
  const plaintext = lib.resolveSalaryEvidence(primary(token), { title: '社群运营（7-20k）', tags: ['GPU 24K 帧'] });
  assert.equal(plaintext.salary, '7-20k');
  assert.equal(plaintext.salarySource, 'title');
  assert.equal(plaintext.salaryFontMaps.length, 0);
  assert.equal(lib.resolveSalaryEvidence(primary(token), { title: '24K 视频处理工程师' }).salary, '');
  assert.equal(lib.resolveSalaryEvidence(primary(token), { title: '社群运营（远程全职｜五险一金丨7-20k）' }).salary, '7-20k');
  assert.equal(lib.resolveSalaryEvidence([], { title: 'FDE前线部署工程师/15K-30k' }).salary, '15K-30k');
  assert.equal(lib.resolveSalaryEvidence([], { title: '视频工程师（8K）' }).salary, '');
  assert.equal(lib.resolveSalaryEvidence([], { title: '项目经理（薪资：20K）' }).salary, '20K');
  assert.equal(lib.resolveSalaryEvidence(primary(token, map(rotated)), { title: '社群运营（8-20K）' }).salaryDecodeFailed, true);
  const disagreement = lib.resolveSalaryEvidence(primary(token, map(rotated)), { title: '社群运营（8-20K）' });
  assert.equal(disagreement.salaryDecodeConflict, true);
  assert.equal(disagreement.salaryDecodeMismatch.expected, '8-20K');
  assert.equal(disagreement.salaryDecodeMismatch.actual, '7-20K');
  assert.equal(lib.resolveSalaryEvidence(primary('14-22K'), { title: '社群运营（8-20K）' }).salary, '14-22K');
  assert.equal(lib.resolveSalaryEvidence(primary('面议'), { tags: ['20K'] }).salary, '面议');
  assert.equal(lib.resolveSalaryEvidence([], { tags: ['薪资：14-30K'] }).salary, '14-30K');
});

test('dedupe and detail budget do not allow failures to overwrite or pass as verified salary', () => {
  const known = job('same', { salary: '15-30K', salarySource: 'detail_salary' });
  const failed = job('same', { salaryDecodeFailed: true, salaryOriginalText: '\uE032K', salary: '27-27K' });
  const other = job('same', { salary: '18-30K' });
  for (const pair of [[known, failed], [failed, known]]) {
    assert.equal(runner.mergeJobs(...pair).salaryMinK, 15);
    const reconciled = runner.reconcileJobSalaries(pair);
    assert.equal(reconciled.every(row => row.salaryMinK === 15), true);
  }
  const conflict = runner.mergeJobs(known, other);
  assert.equal(conflict.salaryDecodeConflict, true);
  assert.equal(conflict.salaryMinK, null);
  assert.equal(runner.mergeJobs(conflict, known).salaryMinK, null);
  assert.equal(runner.reconcileJobSalaries([known, other]).every(row => row.salaryMinK === null), true);

  const newUnknown = job('check', { salaryDecodeFailed: true });
  const rows = [newUnknown, known, job('low', { salary: '7-20K' })];
  assert.deepEqual(Array.from(runner.planDetailTargets(rows, config).targets, target => target.job.url), [known.url, newUnknown.url]);
  assert.deepEqual(Array.from(runner.planDetailTargets(rows, { ...config, detailLimit: 1 }).targets, target => target.job.url), [known.url]);
  for (const detailMode of ['off', 'remote']) {
    assert.equal(runner.planDetailTargets(rows, { ...config, detailMode }).targets.length, 0);
  }
  const diagnostics = runner.salaryDiagnostics([
    { salaryFontMaps: [standard, standard, rotated] }
  ], Array.from({ length: 12 }, (_, i) => ({ ...conflict, title: String(i) })));
  assert.equal(diagnostics.salaryVerifiedFontMapCount, 2);
  assert.equal(diagnostics.digitMapBijectionOk, true);
  assert.equal(diagnostics.salaryDecodeFailedCount, 12);
  assert.equal(diagnostics.salaryDecodeMismatchSamples.length, 10);
  assert.equal(diagnostics.salaryDecodeMismatchSamples[0].actual, '18-30K');
  assert.equal(runner.salaryDiagnostics([{ salaryFontMaps: ['0220456779'] }], []).digitMapBijectionOk, false);
});
