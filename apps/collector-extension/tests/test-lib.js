const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const context = { console };
context.globalThis = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync(require.resolve('../lib.js'), 'utf8'), context);
const lib = context.BossJobFilterLib;
const manifest = require('../manifest.json');
const versionLabel = `v${manifest.version}`;
assert.strictEqual(lib.VERSION, manifest.version, 'export version must match Chrome manifest');
assert.ok(manifest.action.default_title.endsWith(versionLabel));
for (const file of ['popup.html', 'runner.html']) {
  const html = fs.readFileSync(require.resolve('../' + file), 'utf8');
  assert.ok(html.includes(`${versionLabel}</title>`), `${file} title must match Chrome manifest`);
  assert.ok(html.includes(`<small>${versionLabel}</small>`), `${file} heading must match Chrome manifest`);
}

assert.strictEqual(
  lib.cleanMultiline('岗位职责：\r\n  1. 负责 Agent  开发\n\n\n任职要求：\n\t2. 熟悉 Python'),
  '岗位职责：\n1. 负责 Agent 开发\n\n任职要求：\n2. 熟悉 Python'
);
assert.strictEqual(
  lib.cleanMultiline('具备较⾼的⼯程能⼒\u200b，团队⻓期熟悉 RAG。'),
  '具备较高的工程能力，团队长期熟悉 RAG。'
);
assert.strictEqual(
  lib.limitMultilineText('职责：\n1. 开发\n2. 测试', 100),
  '职责：\n1. 开发\n2. 测试'
);
assert.strictEqual(
  lib.decodeBossMultilineText('岗位职责：\n. 负责 Agent 开发').text,
  '岗位职责：\n1. 负责 Agent 开发'
);

const noisyBossPage = [
  '下载App, 不错过Boss每一条消息',
  '微信扫码分享 举报 职位描述',
  '岗位职责：',
  '1. 负责企业级 AI Agent 应用设计、开发和上线。',
  '2. 建设工具调用、RAG 和可观测工作流。',
  '任职要求：',
  '1. 熟悉 Python、FastAPI 和主流大模型 API。',
  '2. 具备真实项目交付与测试经验。',
  '3. 能够编写自动化测试、分析 Trace、定位工具调用失败并持续改进系统可靠性。',
  '4. 与产品和业务团队协作，完成需求分析、方案评审、上线验证和持续迭代。',
  '认证资质 人力资源服务许可证',
  '竞争力分析 查看完整个人竞争力',
  'BOSS 安全提示',
  '更多职位 看过该职位的人还看了'
].join('\n');
const segment = lib.extractJobDescriptionSegment(noisyBossPage);
assert.strictEqual(segment.startMarker, '职位描述');
assert.strictEqual(segment.stopMarker, '认证资质');
assert.ok(segment.sanitized);
assert.ok(segment.text.startsWith('岗位职责：'));
assert.ok(!segment.text.includes('BOSS 安全提示'));
assert.ok(!segment.text.includes('更多职位'));

const sanitizedQuality = lib.assessDescriptionQuality({
  description: segment.text,
  descriptionSource: 'selector:[class*="job-detail"]',
  descriptionSelectorTrust: 'broad',
  descriptionSanitized: true,
  detailAttempted: true,
  detailSucceeded: true
});
assert.strictEqual(sanitizedQuality.descriptionQuality, 'full_jd');
assert.strictEqual(sanitizedQuality.requirementReviewEligible, true);
assert.strictEqual(sanitizedQuality.descriptionNoiseCount, 0);

const noisyQuality = lib.assessDescriptionQuality({
  description: noisyBossPage,
  descriptionSource: 'selector:[class*="job-detail"]',
  descriptionSelectorTrust: 'broad',
  descriptionSanitized: false,
  detailAttempted: true,
  detailSucceeded: true
});
assert.strictEqual(noisyQuality.descriptionQuality, 'partial_jd');
assert.strictEqual(noisyQuality.requirementReviewEligible, false);
assert.ok(noisyQuality.requirementReviewIneligibilityReasons.includes('page_noise_detected'));

const recruiterTailDescription = [
  '岗位职责:',
  '1. 参与大模型相关应用的设计与开发工作',
  '2. 协同团队完成技术方案的实施与优化',
  '3. 探索大模型在实际业务场景中的创新应用',
  '任职要求：',
  '1. 善于沟通、按时完成工作',
  '2. 拥有良好的团队合作精神',
  '3. 具备良好的学习能力',
  '周先生',
  '2月内活跃',
  '谷宇云',
  '·',
  'HR'
].join('\n');
const recruiterSegment = lib.extractJobDescriptionSegment(recruiterTailDescription);
assert.strictEqual(recruiterSegment.stopMarker, 'recruiter_profile');
assert.ok(recruiterSegment.sanitized);
assert.ok(!recruiterSegment.text.includes('周先生'));
assert.ok(!recruiterSegment.text.includes('2月内活跃'));
assert.ok(!recruiterSegment.text.endsWith('HR'));

const orphanBracketSegment = lib.extractJobDescriptionSegment([
  '】',
  '岗位职责：',
  '1. 负责 Agent 平台开发与维护。',
  '2. 推进工具调用和评测体系建设。',
  '任职要求：',
  '1. 本科及以上学历。',
  '2. 熟悉 Python，具备真实项目经验。'
].join('\n'));
assert.ok(orphanBracketSegment.text.startsWith('岗位职责：'));

const companyProfileOnly = [
  '某科技公司成立于2004年，总部位于北京，在武汉、上海和深圳设有分支机构。',
  '公司长期提供IT咨询、应用软件研发与运维、技术人才服务及离岸开发业务。',
  '经过多年经验积累，服务行业覆盖互联网、金融、制造、能源和政务。',
  '1. 获得行业优秀服务商称号',
  '2. 成为大型活动软件服务提供商',
  '3. 持续推动技术创新与业务发展'
].join('\n');
const companyProfileQuality = lib.assessDescriptionQuality({
  description: companyProfileOnly,
  descriptionSource: 'selector:.job-sec-text',
  descriptionSelectorTrust: 'trusted',
  detailAttempted: true,
  detailSucceeded: true
});
assert.strictEqual(companyProfileQuality.descriptionQuality, 'partial_jd');
assert.strictEqual(companyProfileQuality.requirementReviewEligible, false);
assert.strictEqual(companyProfileQuality.descriptionHasRoleEvidenceSignal, false);
assert.ok(companyProfileQuality.requirementReviewIneligibilityReasons.includes('missing_job_evidence'));

const unheadedRealJd = [
  '1. 深入业务场景，负责高价值 AI 应用机会挖掘并设计落地路径。',
  '2. 主导企业级 Agent 系统设计与开发，构建可复用工具平台。',
  '3. 协同业务部门推进试点并制定工程规范，持续跟踪上线效果和失败案例。',
  '4. 建设评测样本、日志和可观测链路，保障系统稳定交付。',
  '1. 本科及以上学历，具备 5 年以上软件开发经验。',
  '2. 精通 Python，熟悉 RAG 与工具调用，有 Agent 项目经验者优先。'
].join('\n');
const unheadedRealQuality = lib.assessDescriptionQuality({
  description: unheadedRealJd,
  descriptionSource: 'selector:.job-sec-text',
  descriptionSelectorTrust: 'trusted',
  detailAttempted: true,
  detailSucceeded: true
});
assert.strictEqual(unheadedRealQuality.descriptionQuality, 'full_jd');
assert.strictEqual(unheadedRealQuality.descriptionHasRoleEvidenceSignal, true);
assert.ok(unheadedRealQuality.descriptionResponsibilitySignalCount >= 2);
assert.ok(unheadedRealQuality.descriptionRequirementSignalCount >= 2);

const unsanitizedRecruiterQuality = lib.assessDescriptionQuality({
  description: `${'补充职责与要求。\n'.repeat(20)}${recruiterTailDescription}`,
  descriptionSource: 'selector:.job-sec-text',
  descriptionSelectorTrust: 'trusted',
  descriptionSanitized: false,
  detailAttempted: true,
  detailSucceeded: true
});
assert.strictEqual(unsanitizedRecruiterQuality.requirementReviewEligible, false);
assert.ok(unsanitizedRecruiterQuality.requirementReviewIneligibilityReasons.includes('page_noise_detected'));

const cases = [
  ['-K', 15, 30],
  ['-K', 25, 50],
  ['-K·薪', 20, 40],
  ['-K', 14, 17],
  ['15K-30k', 15, 30],
  ['1.4-2万/月', 14, 20],
  ['20-40万/年', 16.67, 33.33]
];

const verifiedMap = Object.fromEntries([...lib.PUA_DIGITS].map((char, digit) => [char, String(digit)]));
for (const [input, minK, maxK] of cases) {
  const parsed = lib.parseSalary(input, verifiedMap);
  assert.strictEqual(parsed.minK, minK, `${input} min`);
  assert.strictEqual(parsed.maxK, maxK, `${input} max`);
}

const daily = lib.parseSalary('-元/天', verifiedMap);
assert.strictEqual(daily.type, 'daily');
assert.strictEqual(daily.minK, null);

const remote = lib.detectRemote({ title: 'AI Agent 工程师（全远程）' });
assert.strictEqual(remote.matched, true);
assert.strictEqual(remote.confidence, 'high');

for (const input of [
  { title: '前端开发工程师（远程面试+双休）', area: '宁德·蕉城区' },
  { title: '远程部署工程师', area: '上海·闵行区' },
  { tags: '远程技术服务 / 线上沟通', description: '岗位负责远程办公软件开发。' },
  { title: '全栈开发', rawText: '更多岗位 全国远程', scope: '全国远程' },
  { title: 'AI 产品经理', area: '全国' },
  { description: '如有疑问可远程面试，再沟通工作安排。' }
]) assert.strictEqual(lib.detectRemote(input).status, 'unknown', JSON.stringify(input));

assert.strictEqual(lib.detectRemote({
  title: '高级前端工程师（AI Agent·React/TS·远程）', area: '南京·江宁区'
}).status, 'confirmed');
assert.strictEqual(lib.detectRemote({
  title: 'AI 产品工程师（可远程）', description: '本岗位必须在上海坐班，不接受异地办公。'
}).status, 'rejected');
assert.strictEqual(lib.detectRemote({
  title: '全栈开发（全远程）', description: '现阶段须在深圳现场办公。'
}).status, 'rejected');
assert.strictEqual(lib.detectRemote({
  title: '全栈工程师（可远程）', description: '需要到公司参加面试；录用后无需每周坐班。'
}).status, 'confirmed');
assert.strictEqual(lib.detectRemote({
  title: 'AI 工程师（远程办公待确认）'
}).status, 'unknown');

const onsite = lib.detectRemote({ description: '该岗位不支持远程，必须到岗坐班' });
assert.strictEqual(onsite.matched, false);
assert.strictEqual(onsite.status, 'rejected');

const noHomeOffice = lib.detectRemote({ description: '工作地址在武汉，不接受居家办公' });
assert.strictEqual(noHomeOffice.matched, false);
assert.strictEqual(noHomeOffice.status, 'rejected');
assert.strictEqual(noHomeOffice.negative, true);
assert.deepStrictEqual(Array.from(noHomeOffice.evidence), ['description']);

const recommendedRemoteJob = lib.detectRemote({
  title: 'AI Agent 工程师',
  area: '武汉',
  description: '负责企业级 Agent 平台研发。',
  detailText: '更多职位：AI Agent 大模型应用工程师（全国远程）'
});
assert.strictEqual(recommendedRemoteJob.status, 'unknown');

const remoteSupport = lib.detectRemote({
  description: '在团队安排下参与客户现场或远程支持，协助完成上线验证。'
});
assert.strictEqual(remoteSupport.status, 'unknown');

const remoteMonitoring = lib.detectRemote({
  title: 'AI Agent 架构师',
  description: '系统适配巡检、安防后台数据研判和远程监测。'
});
assert.strictEqual(remoteMonitoring.status, 'unknown');

const notFullyRemote = lib.detectRemote({ description: '该岗位非全远程，需要每周到岗三天' });
assert.strictEqual(notFullyRemote.matched, false);
assert.strictEqual(notFullyRemote.status, 'rejected');

const partialRemote = lib.detectRemote({ description: '不接受全远程，可远程办公两天，其余时间到岗' });
assert.strictEqual(partialRemote.matched, false);
assert.strictEqual(partialRemote.status, 'rejected');
assert.strictEqual(partialRemote.confidence, 'high');
assert.strictEqual(partialRemote.negative, true);

const nationwideRemote = lib.detectRemote({ description: 'AI Agent 大模型应用工程师（全国远程）' });
assert.strictEqual(nationwideRemote.matched, true);
assert.strictEqual(nationwideRemote.status, 'confirmed');
assert.strictEqual(nationwideRemote.confidence, 'high');

const recruiterToday = lib.parseRecruiterActivity('王女士 今日活跃 某科技公司 HR');
assert.strictEqual(recruiterToday.label, '今日活跃');
assert.strictEqual(recruiterToday.status, 'known');
assert.strictEqual(recruiterToday.maxAgeDays, 1);
assert.strictEqual(lib.recruiterActivityWithin('30天内活跃', 30).matched, true);
assert.strictEqual(lib.recruiterActivityWithin('本月活跃', 30).matched, true);
const recruiterTwoMonths = lib.recruiterActivityWithin('2月内活跃', 30);
assert.strictEqual(recruiterTwoMonths.matched, false);
assert.strictEqual(recruiterTwoMonths.reason, 'outside_window');
const recruiterHalfYearAgo = lib.recruiterActivityWithin('半年前活跃', 30);
assert.strictEqual(recruiterHalfYearAgo.matched, false);
assert.strictEqual(recruiterHalfYearAgo.reason, 'stale');
assert.strictEqual(recruiterHalfYearAgo.activity.minAgeDays, 180);
const recruiterUnknown = lib.recruiterActivityWithin('招聘者暂无活跃信息', 30);
assert.strictEqual(recruiterUnknown.matched, false);
assert.strictEqual(recruiterUnknown.reason, 'unknown');
assert.strictEqual(lib.recruiterActivityWithin('', 0).matched, true);

const exactDesignSearch = lib.scoreRelevance({
  title: '视觉设计师资深视觉设计',
  searchKeyword: '视觉设计'
});
assert.ok(exactDesignSearch.score >= 60, 'exact search keyword in title should be highly relevant');
for (const item of [
  { searchKeyword: 'Java 全栈开发', title: '全栈开发工程师（Vue + Java）' },
  { searchKeyword: 'Java Vue', title: '高级 Java 工程师', description: '负责 Vue3 前端页面' },
  { searchKeyword: '全栈开发工程师', title: '全栈工程师（前后端）' },
  { searchKeyword: 'Python 全栈开发', title: 'Python 开发工程师', description: '负责 React 前端界面开发' },
  { searchKeyword: '前端开发工程师', title: 'Web 前端开发（React）' },
  { searchKeyword: 'FDE', title: '前线部署工程师' }
]) assert.ok(lib.scoreRelevance(item).score >= 55, JSON.stringify(item));
assert.strictEqual(lib.scoreRelevance({
  searchKeyword: 'Java 全栈开发', title: 'Java 后端开发工程师', description: '负责后端数据库开发。'
}).score, 0);

const separatedDesignSearch = lib.scoreRelevance({
  title: '餐饮空间设计师',
  searchKeyword: '餐饮设计'
});
assert.ok(separatedDesignSearch.score >= 40, 'domain + design intent should match across title words');

const mixedDesignSearch = lib.scoreRelevance({
  title: '教育-UI设计/创意/视觉设计师-武汉/合肥',
  searchKeyword: '教育设计'
});
assert.ok(mixedDesignSearch.score >= 40, 'domain + design intent should match mixed design titles');

const unrelatedEducationSolution = lib.scoreRelevance({
  title: '解决方案专家（教育行业）',
  searchKeyword: '教育设计'
});
assert.ok(unrelatedEducationSolution.score < 20, 'generic solution role must not pass an unrelated design query');

const mergedKeywordSearch = lib.scoreRelevance({
  title: '平面设计师',
  searchKeywords: ['教育设计', '平面设计']
});
assert.ok(mergedKeywordSearch.score >= 60, 'any merged search keyword should be able to establish relevance');

console.log('All lib tests passed.');

const keywords = [
  'AI 应用开发工程师',
  'AI Agent 工程师',
  '智能体开发工程师',
  '大模型应用开发工程师',
  'RAG 开发工程师',
  'FDE'
];
let metadata = {};
for (let i = 0; i < 20000; i += 1) {
  metadata = lib.mergeSearchMetadata(metadata, {
    searchKeyword: keywords[i % keywords.length],
    page: (i % 5) + 1
  });
}
assert.deepStrictEqual(Array.from(metadata.searchKeywords), keywords);
assert.strictEqual(metadata.pages.length, 5);
assert.ok(metadata.searchKeyword.length < 500, 'aggregated keyword string should stay bounded');

const legacyAggregate = lib.mergeSearchMetadata(
  { searchKeyword: 'AI 应用开发工程师 | AI Agent 工程师' },
  { searchKeyword: 'AI 应用开发工程师' }
);
assert.deepStrictEqual(Array.from(legacyAggregate.searchKeywords), [
  'AI 应用开发工程师',
  'AI Agent 工程师'
]);

const bounded = lib.normalizeStringList(
  Array.from({ length: 500 }, (_, index) => `关键词-${index}`),
  { maxItems: 128 }
);
assert.strictEqual(bounded.length, 128);

console.log('All merge stability tests passed.');
