const fs = require('fs');
const assert = require('assert');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(require.resolve('../popup.html'), 'utf8');
const js = fs.readFileSync(require.resolve('../popup.js'), 'utf8');

for (const copy of [
  '最低月薪门槛（K/月）',
  '怎么判断薪资达标',
  '每个关键词最多搜几页',
  '远程岗位怎么确认',
  '哪些岗位要打开详情页',
  '最多打开多少个详情页',
  '岗位与搜索词最低匹配分',
  '招聘者最近多久活跃',
  '什么时候提前停止翻页',
  '当前实际覆盖范围',
  '结果可能偏少的原因',
  '高级设置（一般不用改）'
]) {
  assert.ok(html.includes(copy), `popup should explain ${copy}`);
}

assert.ok(html.includes('用「关键词 + 远程」全国搜'), 'remote scope copy should explain how nationwide remote is searched');
assert.ok(html.includes('BOSS 不提供“只看远程”的链接参数'), 'remote scope copy should state the URL limitation');
assert.ok(html.includes('data-tooltip='), 'advanced fields should expose hover/focus help');
assert.ok(js.includes("el('coverageSummary')"), 'popup should render a live coverage summary');
assert.ok(js.includes("el('scarcityHints')"), 'popup should render dynamic result scarcity hints');
assert.ok(js.includes('12–20K'), 'strict salary explanation should include a concrete example');
assert.ok(js.includes('建议 2–3 页'), 'one-page searches should explain that coverage is limited');
assert.ok(html.includes('30天内（推荐）'), 'recruiter activity filter should default to the recommended 30-day window');
assert.ok(js.includes('活跃时间未知或无法确认在窗口内时保留'), 'popup should explain uncertain recruiter activity');

function popup(lastConfig) {
  const elements = new Map(), writes = [], tabs = [];
  const element = () => ({
    value: '', textContent: '', style: {}, classList: { add() {}, toggle() {} },
    dataset: {}, parentElement: { parentElement: { style: {} } },
    append() {}, appendChild() {}, addEventListener(event, callback) { this[event] = callback; }
  });
  const get = id => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const context = vm.createContext({
    document: { getElementById: get, createElement: element },
    chrome: {
      storage: { local: { get: async () => ({ lastConfig }), set: async data => writes.push(data) } },
      tabs: { create: async tab => tabs.push(tab) },
      runtime: { getURL: path => path }
    },
    window: { close() {} }
  });
  for (const script of ['cities.js', 'lib.js', 'popup.js']) {
    vm.runInContext(fs.readFileSync(require.resolve('../' + script), 'utf8'), context);
  }
  return { get, writes, tabs, ready: new Promise(resolve => setImmediate(resolve)) };
}

const productKeywords = [
  'AI 产品经理', '人工智能产品经理', 'AI 应用产品经理',
  'AI Agent 产品经理', '智能体产品经理', '大模型产品经理', 'AI 平台产品经理', 'AIGC 产品经理',
  'AI 策略产品经理', 'AI 数据产品经理', 'AI 产品专家', '智能客服产品经理', 'AI 硬件产品经理', 'AI 座舱产品经理'
];

test('fresh install keeps all 19 original terms and adds product roles; exploration remains optional', async () => {
  assert.match(html, /id="appendExplorationKeywords" type="button"/);
  const p = popup();
  await p.ready;
  const field = p.get('keywords');
  const before = field.value;
  assert.deepStrictEqual(before.split('\n'), [
    'AI 应用开发工程师', 'AI 应用开发', 'AI Agent 工程师', '智能体开发工程师', '大模型应用开发工程师',
    'LLM 应用开发', 'AI 产品工程师', 'AI Product Engineer', 'FDE', '前线部署工程师',
    'AI 前线部署工程师', 'AI 交付工程师', 'AI 实施工程师', 'AI 解决方案工程师', '大模型 解决方案工程师',
    'Agent 开发', '多智能体', 'RAG 开发工程师', 'AI 研发工程师',
    ...productKeywords
  ]);
  assert.match(p.get('taskEstimate').textContent, /最多 132 页/);
  p.get('appendExplorationKeywords').click();
  const after = field.value;
  assert.strictEqual(after, before + '\nAI 应用工程师\n大模型工程师\nAI Agent 开发\nAI 技术方案工程师');
  assert.match(p.get('taskEstimate').textContent, /最多 148 页/);
  p.get('appendExplorationKeywords').click();
  assert.strictEqual(field.value, after);
  assert.match(p.get('keywordAppendStatus').textContent, /已全部/);
  assert.deepStrictEqual(p.writes, []);
  assert.deepStrictEqual(p.tabs, []);
});

test('upgrade fills missing product terms without rewriting existing terms or settings', async () => {
  const saved = {
    version: '1.6.6',
    keywords: ['自定义词', 'ＡＩ　ＡＧＥＮＴ 开发', 'ａｉ产品经理', 'AI　AGent产品经理', 'ａｉ应用 开发'],
    selectedCities: [{ name: '上海', code: '101020100' }], scopes: { remote: false },
    minSalaryK: 16, pagesPerQuery: 1, detailMode: 'off'
  };
  const p = popup(saved);
  await p.ready;
  const field = p.get('keywords');
  const added = productKeywords.filter(word => !['AI 产品经理', 'AI Agent 产品经理'].includes(word));
  assert.deepStrictEqual(field.value.split('\n'), [...saved.keywords, ...added]);
  assert.match(p.get('keywordAppendStatus').textContent, /已补齐 12 个 AI 产品搜索词/);
  assert.match(p.get('taskEstimate').textContent, /最多 17 页/);
  assert.deepStrictEqual(p.writes, []);
  assert.deepStrictEqual(p.tabs, []);

  field.value = field.value.split('\n').filter(word => word !== 'AI 座舱产品经理').join('\n');
  field.value += '\n临时编辑\n';
  field.input();
  const edited = field.value;
  p.get('appendExplorationKeywords').click();
  assert.strictEqual(field.value, edited + 'AI 应用工程师\n大模型工程师\nAI 技术方案工程师');
  assert.deepStrictEqual(p.writes, []);
  await p.get('start').click();
  assert.strictEqual(p.writes.length, 1);
  const {lastConfig, pendingConfig} = p.writes[0];
  assert.strictEqual(Array.from(lastConfig.keywords).join('\n'), field.value);
  assert.strictEqual(Array.from(pendingConfig.keywords).join('\n'), field.value);
  assert.strictEqual(lastConfig.version, '1.6.8');
  assert.strictEqual(lastConfig.minSalaryK, 16);
  assert.strictEqual(lastConfig.pagesPerQuery, 1);
  assert.strictEqual(lastConfig.detailMode, 'off');
  assert.strictEqual(lastConfig.selectedCities[0].name, '上海');
  assert.strictEqual(lastConfig.scopes.remote, false);
  assert.ok(!Object.hasOwn(pendingConfig, 'aiProductKeywordsApplied'));
  assert.strictEqual(p.tabs.length, 1);

  const reopened = popup(lastConfig);
  await reopened.ready;
  assert.strictEqual(reopened.get('keywords').value, field.value);
  assert.deepStrictEqual(reopened.writes, []);
  assert.deepStrictEqual(reopened.tabs, []);
});

test('an old list that already contains all product terms is left as-is', async () => {
  const keywords = ['旧词', ...productKeywords].reverse();
  const p = popup({keywords});
  await p.ready;
  assert.strictEqual(p.get('keywords').value, keywords.join('\n'));
  assert.strictEqual(p.get('keywordAppendStatus').textContent, '');
  assert.deepStrictEqual(p.writes, []);
});

console.log('Popup UX copy and guidance tests passed.');
