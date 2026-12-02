const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');
const { snapshot, compareSnapshots } = require('../../../scripts/compare-collector-snapshots.cjs');

const { version } = require('../manifest.json');
const context = vm.createContext({ URL, URLSearchParams, __BOSS_JOB_FILTER_TEST__: true });
for (const file of ['lib.js', 'runner.js', 'content.js']) {
  vm.runInContext(fs.readFileSync(require.resolve('../' + file), 'utf8'), context, { filename: file });
}
const { recordSearchPage, buildSearchCoverage, buildEvidenceCoverage, classify } = context.BossAiRunnerInternals;
const { extractDetail, extractList, scrapeSearchPage } = context.BossAiContentInternals;
const url = id => `https://www.zhipin.com/job_detail/example-${id}.html`;
const scope = { scope: '武汉', scopeType: 'city', cityName: '武汉', cityCode: '101200100', searchQuery: 'AI' };
const page = (n, ids, extra = {}) => ({ observedPage: n, pageState: 'read', jobs: ids.map(id => ({ url: url(id) })), ...extra });
const history = () => ({ seen: new Set(), previous: null, noNewReads: 0 });

test('checks actual link sets; one repeated page does not skip page 3', () => {
  const query = history();
  const city = new Set();
  const take = (n, result) => recordSearchPage(result, { ...scope, page: n }, query, city);
  assert.equal(take(1, page(1, ['a', 'b'])).newWithinQuery, 2);
  const repeated = take(2, page(2, ['b', 'a']));
  assert.equal(repeated.status, 'repeated');
  assert.equal(repeated.sameAsPreviousPage, true);
  assert.equal(repeated.noNewReads, 1);
  const third = take(3, page(3, ['b', 'c']));
  assert.equal(third.status, 'read');
  assert.equal(third.newWithinQuery, 1);
  assert.deepEqual(Array.from(third.newJobUrlsWithinQuery), [url('c')]);
  assert.equal(third.newWithinScope, 1);
  assert.equal(third.noNewReads, 0);
  assert.equal(take(4, page(4, ['a'])).sameAsPreviousPage, false);
  const nextQuery = recordSearchPage(page(1, ['a', 'd']), { ...scope, page: 1 }, history(), city);
  assert.equal(nextQuery.newWithinQuery, 2);
  assert.equal(nextQuery.newWithinScope, 1);
});

test('never treats empty, failed, blocked or mismatched pages as duplicates or as successful card reads', () => {
  const query = history();
  const city = new Set();
  recordSearchPage(page(1, ['a']), { ...scope, page: 1 }, query, city);
  for (const [result, expected] of [
    [page(1, ['a']), 'unready'],
    [{ jobs: [] }, 'unready'],
    [{ error: 'fixture error', jobs: [{ url: url('bad') }] }, 'read_failed'],
    [{ blocked: true, jobs: [{ url: url('bad') }] }, 'blocked'],
    [{ pageState: 'no_results', jobs: [] }, 'no_results']
  ]) {
    const row = recordSearchPage(result, { ...scope, page: 2 }, query, city);
    assert.equal(row.status, expected);
    assert.equal(row.cards, 0);
    assert.equal(row.sameAsPreviousPage, false);
    assert.equal(row.noNewReads, 0);
  }
  assert.equal(city.size, 1);
  const end = recordSearchPage(page(3, ['b'], { lastPage: true }), { ...scope, page: 3 }, query, city);
  assert.equal(end.status, 'last_page');
  assert.equal(end.newWithinScope, 1);
});

test('coverage separates requested and read pages from deduped candidates and scoped filter results', () => {
  const remote = { scope: '全国远程', scopeType: 'remote' };
  const pages = [
    { ...scope, status: 'read', cards: 3, newWithinScope: 3 },
    { ...scope, status: 'unready', cards: 0, newWithinScope: 0 },
    { ...scope, status: 'no_results', cards: 0, newWithinScope: 0 },
    { ...remote, status: 'blocked', cards: 0, newWithinScope: 0 },
    { ...remote, status: 'last_page', cards: 1, newWithinScope: 1 }
  ];
  const { searchCoverage: coverage } = buildSearchCoverage(pages, [
    { job: { ...scope, url: url('a') }, keep: true },
    { job: { ...scope, url: url('b') }, keep: false, reason: '薪资低于阈值' },
    { job: { ...remote, url: url('a') }, keep: true }
  ]);
  assert.deepEqual(Array.from(coverage, row => [
    row.scope, row.requestedPages, row.readPages, row.cardPages, row.rawHits, row.uniqueCards, row.kept
  ]), [['武汉', 3, 2, 1, 3, 3, 1], ['全国远程', 2, 1, 1, 1, 1, 1]]);
  assert.equal(coverage[0].rejectedReasons['薪资低于阈值'], 1);
});

test('follow-up links exclude all homepages, while missing page numbers and failed reads remain separate', () => {
  const remote = { scope: '全国远程', scopeType: 'remote' };
  const row = (where, page, status, observedPage, ids = []) => ({
    ...where, page, status, observedPage,
    cards: ['read', 'repeated'].includes(status) ? Math.max(ids.length, 1) : 0,
    newWithinScope: 0, newWithinQuery: ids.length, newJobUrlsWithinQuery: ids.map(url)
  });
  const { searchCoverage, searchNewLinksAfterFirstPage } = buildSearchCoverage([
    row(scope, 1, 'read', 1, ['home']),
    row(scope, 2, 'read', null, ['city-new', 'shared-new', 'home-later', 'home-remote']),
    row(scope, 2, 'repeated', null),
    row(scope, 2, 'read_failed', null, ['ignore']),
    row(scope, 3, 'unready', null),
    row(scope, 3, 'no_results', null),
    row(scope, 1, 'read', 1, ['home-later']),
    row(remote, 1, 'read', 1, ['home-remote']),
    row(remote, 2, 'read', 2, ['shared-new'])
  ], []);
  assert.deepEqual(JSON.parse(JSON.stringify(searchCoverage[0].followup)), {
    requestedPages: 5, pagesWithNewLinks: 1, pagesWithoutNewLinks: 1, pagesWithUnverifiedNumber: 2,
    unreadPages: 2, explicitEmptyPages: 1, newLinksAfterFirstPage: 3
  });
  assert.equal(searchCoverage[1].followup.newLinksAfterFirstPage, 1);
  assert.equal(searchCoverage[1].followup.pagesWithUnverifiedNumber, 0);
  assert.equal(searchNewLinksAfterFirstPage, 2);
});

test('evidence coverage separates remote inspection outcomes and incomparable salary from below-threshold salary', () => {
  const config = { minSalaryK: 14, remotePolicy: 'cardOrDetail' };
  const rows = [
    { url: url('a'), salary: '20-30K', title: '后端工程师（全国远程）' },
    { url: url('b'), salary: '面议' },
    { url: url('c'), salary: '300-500元/天', detailAttempted: true },
    { url: url('d'), salary: '80-90元/小时', detailAttempted: true, detailSucceeded: true },
    { url: url('e'), salary: '8-10K', description: '不接受远程办公。' },
    { url: url('a') + '?track=test', salary: '', scopeType: 'city', scope: '武汉', detailText: '30-40K Kubernetes' }
  ].map(row => classify({ scopeType: 'remote', scope: '全国远程', ...row }, config));
  const result = JSON.parse(JSON.stringify(buildEvidenceCoverage(rows, [rows[0].job], config)));
  assert.deepEqual(result, {
    scopedCandidates: 6, distinctIdentifiedJobs: 5, retainedJobs: 1,
    salary: { atOrAboveThreshold: 1, belowThreshold: 1, negotiable: 1, daily: 1, hourly: 1, unknown: 1 },
    remote: { confirmed: 1, notAttempted: 1, detailFailed: 1, checkedWithoutEvidence: 1, explicitlyUnsupported: 1 }
  });
  assert.equal(rows.at(-1).job.skills.includes('Kubernetes'), false);
  assert.equal(rows.at(-1).keep, false);
});

test('snapshot reconciliation uses canonical IDs and distinguishes text changes from missing evidence', () => {
  const before = snapshot([
    { link: url('a') + '?track=old', description: '旧正文' },
    { link: url('b'), description: '原文' },
    { link: url('b'), description: '有冲突的重复项' },
    { link: 'https://example.com/job_detail/example-fake.html' }
  ]);
  const after = snapshot({ version, jobs: [
    { url: url('a') + '#after', description: '新正文', descriptionQuality: 'full_jd', requirementReviewEligible: true },
    { url: url('b') },
    { url: url('c'), description: '初次采到', descriptionQuality: 'full_jd', requirementReviewEligible: true }
  ] }, { pageStats: [{ status: 'read' }, { cards: 0 }, { status: 'unready' }] });
  const result = compareSnapshots(before, after);
  assert.deepEqual(result.counts, { newToSnapshot: 1, repeated: 2, bodyChanged: 1, insufficientEvidence: 2 });
  assert.equal(result.before.version, null);
  assert.equal(result.before.recordedPageAttempts, null);
  assert.equal(result.before.duplicateRows, 1);
  assert.equal(result.before.withoutIdentity, 1);
  assert.equal(result.after.pageStatuses.unknown, 1);
  assert.doesNotMatch(JSON.stringify(result), /zhipin|旧正文|新正文/);
});

function element(text = '', options = {}) {
  return {
    innerText: text,
    href: options.href,
    value: options.value,
    getClientRects: () => options.hidden ? [] : [{}],
    getAttribute: key => options.attributes?.[key] ?? null,
    querySelector: key => options.one?.[key] ?? null,
    querySelectorAll: key => options.many?.[key] ?? [],
    closest: key => options.closest?.(key) ?? null,
    contains: node => options.contains?.includes(node) ?? false
  };
}

test('reads all 15 title links from the new left-hand layout, never the right panel or hidden cards', () => {
  const layoutSelector = '.page-jobs-main .job-recommend-result .job-list-container > ul.rec-job-list';
  const cardSelector = ':scope > .card-area > .job-card-wrap > li.job-card-box';
  const titleSelector = '.job-info .job-title > a.job-name[href*="/job_detail/"]';
  const linkSelector = 'a[href*="/job_detail/"]';
  const makeCard = (n, hidden = false) => {
    const title = element(`后端工程师 ${n}`, { href: url(n) + '?track=test' });
    return {
      title, card: element(`后端工程师 ${n} 20-30K 武汉·洪山区 李先生`, {
        hidden,
        one: {
          '.company-location': element('武汉·洪山区'),
          '.boss-name': element('李先生'),
          '.company-name': n === 0 ? element('示例公司') : null,
          '.job-salary': n === 1 ? element('20-30K', { hidden: true }) : element('20-30K')
        },
        many: { [titleSelector]: [title] }
      })
    };
  };
  const rows = Array.from({ length: 15 }, (_, i) => makeCard(i));
  const hidden = makeCard('hidden', true);
  const panel = element('更多岗位', { href: url('detail-panel') });
  const list = element('', { many: { [cardSelector]: [...rows.map(r => r.card), hidden.card] } });
  const meta = { ...scope, page: 1 };
  let shownQuery = 'AI';
  let rootCopies = [list];
  context.location = new URL('https://www.zhipin.com/web/geek/jobs?query=AI&city=101200100&page=1');
  context.getComputedStyle = () => ({ visibility: 'visible' });
  context.document = {
    title: '', readyState: 'complete', body: element(),
    querySelectorAll: key => ({
      [layoutSelector]: rootCopies,
      [linkSelector]: [panel, ...rows.map(r => r.title), hidden.title],
      input: [element('', { value: shownQuery })],
    })[key] || []
  };
  const result = extractList(meta);
  assert.equal(result.layout, 'rec_job_list');
  assert.equal(result.observedPage, null);
  assert.deepEqual(Array.from(result.jobs, job => job.url), rows.map((_, i) => url(i)));
  assert.deepEqual(Array.from(result.jobs, job => [job.salary, job.area, job.company]),
    rows.map((_, i) => [i === 1 ? '' : '20-30K', '武汉·洪山区', i === 0 ? '示例公司' : '']));
  const unchecked = classify(result.jobs[1], { minSalaryK: 14 });
  assert.equal(unchecked.job.salaryMinK, null);
  assert.equal(unchecked.reason, '薪资无法解析');
  shownQuery = '另一个搜索';
  assert.equal(extractList(meta).issue, 'visible_query_mismatch');
  shownQuery = 'AI';
  rootCopies = [list, element()];
  assert.equal(extractList(meta).issue, 'main_list_ambiguous');
});

test('content reads the existing main list only and distinguishes explicit empty and unread pages', () => {
  const anchorSelector = 'a[href*="/job_detail/"]';
  const card = element('后端工程师 20-30K', { one: { '.job-name': element('后端工程师'), '.company-name': element('示例公司') } });
  const normal = element('后端工程师', { href: url('a') + '?lid=tracking', closest: selector => selector.includes('.job-card-wrapper') ? card : null });
  const side = element('推荐岗位', { href: url('side') });
  const hidden = element('隐藏岗位', { href: url('hidden'), hidden: true });
  const recommended = element('推荐岗位', { href: url('nested'), closest: selector =>
    selector.includes('.recommend-job') || selector.includes('.job-card-wrapper') ? card : null });
  const pager = element('2', { closest: selector => selector === 'nav' ? nav : null });
  const nav = element('', { one: { '[rel~="next"]': element('下一页', { attributes: { 'aria-disabled': 'true' } }) } });
  const validList = element('', {
    contains: [card], many: { [anchorSelector]: [normal, hidden, recommended], 'nav [aria-current="page"]': [pager] }
  });
  const setPage = (list, path = '/web/geek/jobs?query=AI&city=101200100&page=1', title = '') => {
    context.location = new URL('https://www.zhipin.com' + path);
    context.getComputedStyle = () => ({ visibility: 'visible' });
    context.document = {
      title, readyState: 'complete', body: element(),
      querySelectorAll: key => key === '.job-list-box' ? list : key === anchorSelector ? [side] : []
    };
  };
  const meta = { ...scope, page: 1 };
  setPage([validList]);
  assert.equal(extractList(meta).issue, 'visible_page_mismatch');
  setPage([validList], '/web/geek/jobs?query=AI&city=101200100&page=2');
  const result = extractList({ ...meta, page: 2 });
  assert.deepEqual(Array.from(result.jobs, j => j.url), [url('a')]);
  assert.equal(result.observedPage, 2);
  assert.equal(result.lastPage, true);
  setPage([], undefined, '请完成安全验证');
  assert.equal(extractList(meta).blocked, true);
  setPage([]);
  assert.equal(extractList(meta).pageState, 'unready');
  setPage([element('暂无相关职位')]);
  assert.equal(extractList(meta).pageState, 'no_results');
  setPage([validList], '/web/geek/jobs?query=AI&city=101280600&page=1');
  assert.equal(extractList(meta).pageState, 'unready');
});

test('search shell and unrecognized lists are diagnosed without taking links outside the main list', () => {
  const meta = { ...scope, page: 1 };
  const recommended = element('推荐岗位', { href: url('recommend'), closest: key =>
    key.includes('.recommend-job') ? {} : null });
  const footer = element('职位搜索', { href: 'https://www.zhipin.com/job_detail/' });
  const loose = element('未识别容器内的岗位', { href: url('loose') });
  const setDocument = ({ readyState = 'complete', lists = [], anchors = [] } = {}) => {
    context.location = new URL('https://www.zhipin.com/web/geek/jobs?query=AI&city=101200100');
    context.getComputedStyle = () => ({ visibility: 'visible' });
    context.document = {
      title: '', readyState,
      querySelectorAll: key => ({
        input: [element('', { value: 'AI' })],
        '.job-list-box': lists,
        'a[href*="/job_detail/"]': anchors
      })[key] || []
    };
  };
  for (const [doc, issue] of [
    [{ readyState: 'loading' }, 'document_loading'],
    [{ anchors: [footer, recommended] }, 'search_shell_without_results'],
    [{ anchors: [footer, loose] }, 'main_list_unrecognized'],
    [{ lists: [element(), element()], anchors: [loose] }, 'main_list_ambiguous']
  ]) {
    setDocument(doc);
    const result = extractList(meta);
    assert.equal(result.pageState, 'unready');
    assert.equal(result.issue, issue);
    assert.equal(result.jobs.length, 0);
  }
});

test('waits for delayed main cards without scrolling an unread or verification page', async () => {
  const meta = { ...scope, page: 1 };
  const card = element('后端工程师 20-30K', { one: { '.job-name': element('后端工程师') } });
  const anchor = element('后端工程师', { href: url('delayed'), closest: key =>
    key.includes('.job-card-wrapper') ? card : null });
  const list = element('', { contains: [card], many: { 'a[href*="/job_detail/"]': [anchor] } });
  for (const [scenario, expected, ticks] of [
    ['delayed', 'read', 2], ['shell', 'unready', 16], ['verification', 'blocked', 1], ['empty', 'no_results', 0]
  ]) {
    let tick = 0;
    let scrolls = 0;
    context.location = new URL('https://www.zhipin.com/web/geek/jobs?query=AI&city=101200100');
    context.window = { scrollTo: () => { ++scrolls; } };
    context.getComputedStyle = () => ({ visibility: 'visible' });
    context.setTimeout = (callback, ms) => queueMicrotask(() => {
      if (ms === 500) ++tick;
      callback();
    });
    context.document = {
      get title() { return scenario === 'verification' && tick ? '请完成安全验证' : ''; },
      readyState: 'complete',
      body: { scrollHeight: 600 },
      querySelectorAll(key) {
        if (key !== '.job-list-box') return [];
        if (scenario === 'empty') return [element('暂无相关职位')];
        return scenario === 'delayed' && tick >= 2 ? [list] : [];
      }
    };
    const outcome = await scrapeSearchPage(meta, {});
    assert.equal(outcome.pageState, expected, scenario);
    assert.equal(tick, ticks, scenario);
    assert.equal(scrolls > 0, scenario === 'delayed', scenario);
    assert.deepEqual(Array.from(outcome.jobs, job => job.url), scenario === 'delayed' ? [url('delayed')] : []);
  }
});

function searchHarness(readPage, config = {}, navigationIssue = '') {
  const local = vm.createContext({ URL, URLSearchParams, Blob, __BOSS_JOB_FILTER_TEST__: true });
  const elements = new Map();
  const requested = [];
  const listeners = new Set();
  const downloads = [];
  const saved = [];
  let pendingConfig = {
    scopes: { wuhan: true }, keywords: ['first', 'second'], pagesPerQuery: 3,
    detailMode: 'off', smartStop: true, ...config
  };
  local.setTimeout = (callback, ms) => {
    if (ms !== 30_000 && (ms !== 70_000 || navigationIssue === 'navigation_timeout')) queueMicrotask(callback);
  };
  local.clearTimeout = () => {};
  local.document = { getElementById(id) {
    if (!elements.has(id)) elements.set(id, { textContent: '' });
    return elements.get(id);
  } };
  local.chrome = { tabs: {
    create: async () => ({ id: 7 }),
    onUpdated: {
      addListener: listener => listeners.add(listener),
      removeListener: listener => listeners.delete(listener)
    },
    async update(id, { url }) {
      if (url) {
        const params = new URL(url).searchParams;
        requested.push([params.get('query'), Number(params.get('page'))]);
        if (navigationIssue === 'navigation_failed') throw new Error('test navigation failed');
        if (!navigationIssue) for (const listener of listeners) listener(id, { status: 'complete' });
      }
    },
    async sendMessage(_id, { type, meta }) { return readPage(meta, type); }
  }, storage: { local: {
    async get() { return { pendingConfig }; },
    async set(data) { saved.push(data); },
    async remove(key) { assert.equal(key, "pendingConfig"); pendingConfig = undefined; }
  } }, downloads: {
    async download({ filename, url }) {
      const data = await (await fetch(url)).text();
      URL.revokeObjectURL(url);
      downloads.push({ filename, data });
    }
  } };
  for (const file of ['lib.js', 'runner.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../' + file), 'utf8'), local, { filename: file });
  }
  return { ...local.BossAiRunnerInternals, requested, elements, downloads, saved, config: pendingConfig, document: local.document };
}

test('batch loop reaches page 3 on overlap or unread page and stops on a confirmed last page', async () => {
  const harness = searchHarness(meta => {
    if (meta.searchKeyword === 'end') return page(1, ['a'], { lastPage: true });
    if (meta.searchKeyword === 'unready' && meta.page === 2) return { jobs: [], pageState: 'unready' };
    return page(meta.page, [meta.page === 3 ? 'new' : 'a']);
  }, { keywords: ['overlap', 'unready', 'end'] });
  await harness.collectSearchPages(harness.config);
  assert.deepEqual(harness.requested, [
    ['overlap', 1], ['overlap', 2], ['overlap', 3], ['unready', 1], ['unready', 2], ['unready', 3], ['end', 1]
  ]);
  const log = harness.elements.get('log').textContent;
  assert.match(log, /链接集合与上一页相同/);
  assert.match(log, /页面未就绪或无法确认/);
  assert.match(log, /站点标记末页/);
});

test('new layout keeps the original candidates when later pages cannot be confirmed', async () => {
  const harness = searchHarness(() => page(null, ['a'], { layout: 'rec_job_list' }), { keywords: ['first'] });
  await harness.run();
  const exportOf = kind => JSON.parse(harness.downloads.find(file => file.filename.includes(`-${kind}-`)).data);
  const diagnostic = exportOf('diagnostics');
  assert.deepEqual(diagnostic.pageStats.map(r => [r.layout, r.issue, r.newWithinQuery]), [
    ['rec_job_list', '', 1], ['rec_job_list', 'pagination_unverified', 0], ['rec_job_list', 'pagination_unverified', 0]
  ]);
  assert.equal(exportOf('report').candidates.length, 1);
  assert.match(harness.document.title, /部分完成（搜索覆盖不完整）/);
});

test('new URLs are kept and reported without claiming an unverified page number', async () => {
  const harness = searchHarness(meta => page(null, [`new-${meta.page}`], { layout: 'rec_job_list' }), {
    keywords: ['first'], pagesPerQuery: 2
  });
  await harness.run();
  const { diagnostics, report } = harness.saved[0].lastRun;
  const { followup } = diagnostics.searchCoverage[0];
  assert.equal(followup.pagesWithNewLinks, 1);
  assert.equal(followup.pagesWithUnverifiedNumber, 1);
  assert.equal(followup.newLinksAfterFirstPage, 1);
  assert.equal(report.candidates.length, 2);
  assert.ok(!('searchCoverage' in report));
  assert.match(harness.document.title, /完成（有后续页码未核实）/);
});

test('navigation, extension messaging and content errors get distinct diagnostic codes', async () => {
  for (const expected of ['navigation_timeout', 'navigation_failed', 'message_failed', 'content_read_failed']) {
    const navigationIssue = expected.startsWith('navigation_') ? expected : '';
    let sent = 0;
    const harness = searchHarness(() => {
      sent += 1;
      if (expected === 'message_failed') throw new Error('test message failed');
      return { error: true, issue: 'content_read_failed' };
    }, { keywords: ['first'], pagesPerQuery: 1 }, navigationIssue);
    await harness.run();
    assert.equal(harness.downloads.length, 1);
    assert.equal(harness.saved.length, 0);
    const [row] = JSON.parse(harness.downloads[0].data).pageStats;
    assert.equal(row.status, 'read_failed');
    assert.equal(row.issue, expected);
    assert.equal(sent, navigationIssue ? 0 : expected === 'message_failed' ? 8 : 1);
  }
});

const unreadShell = { pageState: 'unready', issue: 'search_shell_without_results', jobs: [] };

test('isolated unread search shell does not stop other searches or the configured detail pass', async () => {
  const detailCalls = [];
  const harness = searchHarness((meta, type) => {
    if (type === 'SCRAPE_DETAIL') {
      detailCalls.push(meta.url);
      return {
        url: meta.url, company: '详情核实公司', collectedAt: '2026-01-01',
        description: '岗位职责：负责开发和运维。任职要求：熟悉 Python。'.repeat(12),
        descriptionSource: 'selector:.job-sec-text', descriptionSelectorTrust: 'trusted', descriptionSanitized: true
      };
    }
    if (meta.searchKeyword === 'AI Product Engineer' && meta.scopeType === 'city') return unreadShell;
    if (meta.searchKeyword === 'FDE' && meta.scopeType === 'city') {
      return { ...page(meta.page, []), lastPage: true, jobs: [{
        ...scope, url: url('saved'), title: 'FDE', salary: '20-30K', company: ''
      }] };
    }
    return { pageState: 'no_results', jobs: [] };
  }, {
    scopes: { wuhan: true, remote: true }, keywords: ['AI Product Engineer', 'FDE'],
    detailMode: 'matched', detailLimit: 1, minSalaryK: 14
  });
  await harness.run();
  assert.deepEqual(harness.requested.filter(([query]) => query), [
    ['AI Product Engineer', 1], ['AI Product Engineer 远程', 1], ['FDE', 1], ['FDE 远程', 1]
  ]);
  assert.deepEqual(detailCalls, [url('saved')]);
  const { diagnostics, report } = harness.saved[0].lastRun;
  assert.equal(diagnostics.searchStopReason, null);
  assert.equal(diagnostics.pageStats[0].issue, 'search_shell_without_results');
  assert.equal(diagnostics.pageStats[0].skippedAfterUnreadFirstPage, 2);
  assert.equal(diagnostics.searchCoverage[0].skippedAfterUnreadFirstPage, 2);
  assert.equal(diagnostics.counts.detailSucceeded, 1);
  assert.equal(report.jobs[0].company, '详情核实公司');
  assert.equal(report.jobs[0].descriptionQuality, 'full_jd');
  assert.match(harness.document.title, /部分完成/);
});

test('in-budget empty-shell batch stops after three reads and exports diagnostics only', async () => {
  const harness = searchHarness(() => unreadShell, {
    scopes: { wuhan: true, remote: true }, keywords: Array.from({ length: 5 }, (_, i) => `keyword ${i}`),
    smartStop: false
  });
  await harness.run();
  assert.deepEqual(harness.requested, [['keyword 0', 1], ['keyword 0 远程', 1], ['keyword 1', 1]]);
  assert.equal(harness.saved.length, 0); // Keep any previous successful report in storage.
  assert.equal(harness.downloads.length, 1);
  assert.ok(harness.downloads[0].filename.startsWith(`boss-job-filter-diagnostics-v${version}-`));
  const diagnostic = JSON.parse(harness.downloads[0].data);
  assert.equal(diagnostic.version, version);
  assert.equal(diagnostic.searchPageLimit, 30);
  assert.equal(diagnostic.searchStopReason, 'consecutive_unread_pages');
  assert.equal(diagnostic.counts.rawCards, 0);
  assert.equal(diagnostic.pageStats.length, 3);
  assert.match(harness.document.title, /采集失败/);
  assert.doesNotMatch(harness.elements.get('log').textContent, /占位最多的过滤原因/);
});

test('a one-page unread trial is not successful zero; site-confirmed no results still is', async () => {
  for (const [result, failure] of [[unreadShell, true], [{ pageState: 'no_results', jobs: [] }, false]]) {
    const harness = searchHarness(() => result, { keywords: ['first'], pagesPerQuery: 1 });
    await harness.run();
    assert.equal(harness.requested.length, 1);
    assert.equal(harness.saved.length, failure ? 0 : 1);
    assert.equal(harness.downloads.length, failure ? 1 : 4);
    assert.match(harness.document.title, failure ? /采集失败/ : /完成（站点明确无结果）/);
    assert.match(harness.elements.get('log').textContent, failure ? /没有读到岗位卡片/ : /没有岗位进入过滤/);
    assert.doesNotMatch(harness.elements.get('log').textContent, /占位最多的过滤原因/);
  }
});

test('a real card excluded by the salary filter remains a successful zero with the filter reason', async () => {
  const harness = searchHarness(() => ({
    ...page(1, []), jobs: [{ ...scope, url: url('lowpay'), title: '后端工程师', salary: '8-10K' }]
  }), { keywords: ['AI'], pagesPerQuery: 1, minSalaryK: 14 });
  await harness.run();
  assert.match(harness.document.title, /^完成：筛选出 0 条岗位/);
  assert.match(harness.elements.get('log').textContent, /占位最多的过滤原因：薪资低于阈值 1 条/);
  assert.ok(harness.downloads.every(({ filename }) => filename.includes(`-v${version}-`)));
  assert.equal(harness.saved[0].lastRun.report.version, version);
  assert.equal(harness.saved[0].lastRun.report.candidates.length, 1);
  assert.equal(harness.saved[0].lastRun.report.jobs.length, 0);
});

test('confirmed empty page resets consecutive failures; cutoff preserves collected cards and skips new details', async () => {
  const seenTypes = [];
  const harness = searchHarness((meta, type) => {
    seenTypes.push(type);
    if (meta.searchKeyword === 'first' && meta.page === 1) {
      return { ...page(1, []), jobs: [{ url: url('saved'), title: '示例岗位', salary: '20-30K' }] };
    }
    if (meta.searchKeyword === 'second') return { pageState: 'no_results', jobs: [] };
    return { pageState: 'unready', issue: 'main_list_unrecognized', jobs: [] };
  }, { keywords: ['first', 'second', 'third', 'unused'], detailMode: 'matched' });
  await harness.run();
  assert.deepEqual(harness.requested.map(([key]) => key), ['first', 'first', 'first', 'second', 'third', 'third', 'third']);
  assert.ok(seenTypes.every(type => type === 'SCRAPE_PAGE'));
  assert.equal(harness.saved[0].lastRun.diagnostics.counts.rawCards, 1);
  assert.equal(harness.saved[0].lastRun.diagnostics.counts.detailStopReason, 'search_interrupted');
  assert.equal(harness.saved[0].lastRun.diagnostics.counts.detailTargetsUnattempted, 1);
  assert.equal(harness.saved[0].lastRun.report.candidates.length, 1);
  assert.match(harness.document.title, /部分完成/);
});

function detailHarness(readDetail, unverified = []) {
  const local = vm.createContext({
    URL, URLSearchParams,
    __BOSS_JOB_FILTER_TEST__: true,
    setTimeout(callback, ms) {
      const timer = { cancelled: false };
      if (ms !== 70_000) queueMicrotask(() => { if (!timer.cancelled) callback(); });
      return timer;
    },
    clearTimeout(timer) { if (timer) timer.cancelled = true; },
    document: { getElementById: () => log }
  });
  const log = { textContent: '' };
  const listeners = new Set();
  const navigated = [];
  local.chrome = { tabs: {
    onUpdated: {
      addListener: listener => listeners.add(listener),
      removeListener: listener => listeners.delete(listener)
    },
    async update(id, { url }) {
      if (!url) return;
      navigated.push(url);
      for (const listener of listeners) listener(id, { status: 'complete' });
    },
    async sendMessage(_id, { meta }) { return readDetail(meta); }
  } };
  for (const file of ['lib.js', 'runner.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../' + file), 'utf8'), local, { filename: file });
  }
  const { enrichDetails, buildStatistics } = local.BossAiRunnerInternals;
  const jobs = ['a', 'b', 'c'].map(id => ({
    ...scope, url: url(id), title: '后端工程师 ' + id, salary: '20-30K', recruiterActive: '今日活跃',
    company: id === 'b' ? '卡片公司' : '',
    ...(unverified.includes(id) ? { salary: '', salaryDecodeFailed: true, salaryOriginalText: '\uE032K' } : {})
  }));
  return {
    navigated,
    async collect() {
      const output = await enrichDetails(jobs, { detailMode: 'matched', detailLimit: 3 });
      return { output, totals: buildStatistics([], output).totals };
    }
  };
}

test('verification stops opening details immediately, preserving completed and unattempted outcomes', async () => {
  const harness = detailHarness(meta => meta.url === url('b')
    ? { blocked: true } : { description: '示例正文', collectedAt: '2026-01-01' });
  const { output, totals } = await harness.collect();
  assert.deepEqual(harness.navigated, [url('a'), url('b')]);
  assert.equal(output[0].detailSucceeded, true);
  assert.equal(output[1].detailSucceeded, false);
  assert.equal(Boolean(output[2].detailAttempted), false);
  assert.equal(totals.detailTargetsUnattempted, 1);
  assert.equal(totals.detailStopReason, 'site_verification_required');
});

test('an ordinary detail read failure does not stop the queue', async () => {
  const harness = detailHarness(meta => meta.url === url('b')
    ? { error: 'ordinary read failure' } : { description: '示例正文', collectedAt: '2026-01-01' });
  const { output, totals } = await harness.collect();
  assert.deepEqual(harness.navigated, [url('a'), url('b'), url('c')]);
  assert.deepEqual(Array.from(output, job => job.detailSucceeded), [true, false, true]);
  assert.equal(totals.detailTargetsUnattempted, 0);
  assert.equal(totals.detailStopReason, null);
});

test('budget is checked before navigation and runner cannot reload a stale pending batch', async () => {
  const harness = searchHarness(() => assert.fail('must not read the site'), { pagesPerQuery: 10,
    keywords: ['a', 'b', 'c', 'd'] });
  await assert.rejects(harness.run(), /单轮最多搜索 32 页/);
  assert.deepEqual(harness.requested, []);
  await assert.rejects(harness.run(), /没有读取到配置/);
});

test('blocked first search stops the whole batch and does not overwrite last run', async () => {
  const harness = searchHarness(() => ({blocked: true}), { detailMode: 'matched' });
  await harness.run();
  assert.deepEqual(harness.requested, [['first', 1]]);
  assert.deepEqual(harness.saved, []);
  assert.equal(harness.downloads.length, 1);
  assert.match(harness.downloads[0].filename, /diagnostics/);
  assert.match(harness.elements.get('log').textContent, /不会自动继续搜索或补采/);
});

test('detail enrichment carries observed folding into the normalized report', async () => {
  const harness = detailHarness(() => ({
    collectedAt: '2026-01-01', description: '岗位职责：负责开发和运维。任职要求：熟悉 Python。'.repeat(12),
    descriptionSource: 'selector:.job-sec-text', descriptionSelectorTrust: 'trusted',
    requirementReviewIneligibilityReasons: ['visible_description_folded']
  }));
  const { output } = await harness.collect();
  assert.ok(output.every(job => job.detailSucceeded && !job.requirementReviewEligible));
  assert.ok(output.every(job => job.descriptionQuality === 'partial_jd'));
});

test('only a detail for the same URL can fill a blank company, and never overwrite a card company', async () => {
  const harness = detailHarness(meta => ({
    url: meta.url === url('c') ? url('unrelated') : meta.url,
    collectedAt: '2026-01-01', description: '示例正文', company: '详情公司'
  }));
  const { output } = await harness.collect();
  assert.deepEqual(Array.from(output, job => job.company), ['详情公司', '卡片公司', '']);
  assert.equal(output[2].detailSucceeded, false);
});

test('spare detail slots recover unverified salary only when the same job URL is proven', async () => {
  const harness = detailHarness(meta => ({
    url: meta.url === url('b') ? meta.url : undefined,
    salary: '16-26K', salarySource: 'detail_salary', collectedAt: '2026-01-01', description: '示例正文'
  }), ['b', 'c']);
  const { output, totals } = await harness.collect();
  assert.deepEqual(Array.from(output, job => job.salary), ['20-30K', '16-26K', '']);
  assert.equal(output[1].salaryDecodeFailed, false);
  assert.equal(output[2].salaryDecodeFailed, true);
  assert.equal(totals.detailTargetsPlannedSalaryChecks, 2);
});


test('bulk detail does not treat a login prompt or a changed tab as a successful read', () => {
  context.location = new URL('https://www.zhipin.com/web/user/login');
  context.document = { title: '用户登录', querySelectorAll: () => [] };
  assert.equal(extractDetail({ url: url('a') }).blocked, true);
  context.location = new URL(url('b'));
  assert.match(extractDetail({ url: url('a') }).error, /地址已变化/);
});
