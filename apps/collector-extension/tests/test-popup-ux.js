const fs = require('fs');
const assert = require('assert');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(require.resolve('../popup.html'), 'utf8');
const js = fs.readFileSync(require.resolve('../popup.js'), 'utf8');
const { version } = require('../manifest.json');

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
assert.ok(js.includes('先试更贴近的关键词'), 'one-page searches should explain that coverage is limited');
assert.ok(html.includes('30天内（推荐）'), 'recruiter activity filter should default to the recommended 30-day window');
assert.ok(js.includes('活跃时间未知或无法确认在窗口内时保留'), 'popup should explain uncertain recruiter activity');

function popup(lastConfig) {
  const elements = new Map(), writes = [], tabs = [];
  const element = () => ({
    value: '', textContent: '', style: {}, classList: { add() {}, toggle() {} },
    dataset: {}, parentElement: { parentElement: { style: {} } },
    setAttribute(name, value) { this[name] = value; }, focus() {},
    append() {}, appendChild() {}, addEventListener(event, callback) { this[event] = callback; }
  });
  const get = id => {
    if (!elements.has(id)) elements.set(id, { ...element(), hidden: id === 'cityPicker' });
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

const presets = {
  aiEngineering: [
    'AI 应用开发', 'AI 应用工程师', 'AI Agent 工程师', '智能体开发工程师',
    '大模型应用开发工程师', 'LLM 应用开发', 'RAG 开发工程师', 'AI 全栈开发', 'AI 前端开发工程师'
  ],
  aiProductDelivery: [
    'AI 产品经理', '智能体产品经理', '大模型产品经理', 'AI 产品工程师',
    'FDE', '前线部署工程师', 'AI 交付工程师', 'AI 实施工程师', 'AI 解决方案工程师'
  ],
  general: [
    'Java 全栈开发', 'Java Vue', 'Python 全栈开发', '全栈开发工程师',
    '前端开发工程师', 'Vue 前端', 'React 前端', '产品经理', 'B 端产品经理'
  ]
};

test('three templates cover 27 terms but only replace one nine-term draft at a time', async () => {
  const p = popup();
  await p.ready;
  assert.strictEqual(p.get('keywordPreset').value, 'aiEngineering');
  assert.deepStrictEqual(p.get('keywords').value.split('\n'), presets.aiEngineering);
  assert.strictEqual(p.get('remote').checked, false);
  assert.match(p.get('taskEstimate').textContent, /最多 9 个搜索页 \+ 8 个详情页/);
  assert.strictEqual(new Set(Object.values(presets).flat()).size, 27);
  for (const [preset, words] of Object.entries(presets)) {
    p.get('keywordPreset').value = preset;
    p.get('useKeywordTemplate').click();
    assert.deepStrictEqual(p.get('keywords').value.split('\n'), words);
  }
  p.get('remote').checked = true;
  p.get('remote').change();
  assert.match(p.get('taskEstimate').textContent, /最多 18 个搜索页 \+ 8 个详情页/);
  assert.deepStrictEqual(p.writes, []);
  assert.deepStrictEqual(p.tabs, []);
});

test('legacy settings stay intact without silently adding keywords; over-budget plans do not start', async () => {
  const keywords = Array.from({length: 33}, (_, i) => `旧词${i}`);
  const saved = { version: '1.6.8', keywords, pagesPerQuery: 2, detailLimit: 40, remotePolicy: 'loose',
    selectedCities: [{name: '上海', code: '101020100'}], scopes: {remote: true}, minSalaryK: 16 };
  const p = popup(saved);
  await p.ready;
  assert.strictEqual(p.get('keywords').value, keywords.join('\n'));
  assert.strictEqual(p.get('remotePolicy').value, 'cardOrDetail');
  assert.match(p.get('taskEstimate').textContent, /132 个搜索页/);
  await p.get('start').click();
  assert.match(p.get('status').textContent, /单轮最多搜索 32 页/);
  assert.deepStrictEqual(p.writes, []);
  assert.deepStrictEqual(p.tabs, []);

  p.get('keywordPreset').value = 'general';
  p.get('useKeywordTemplate').click();
  assert.deepStrictEqual(p.get('keywords').value.split('\n'), presets.general);
  assert.strictEqual(p.get('remote').checked, true);
  assert.deepStrictEqual(p.writes, []);
  p.get('keywords').value += '\nＪＡＶＡ　ＶＵＥ\n自定义';
  p.get('keywords').input();
  assert.match(p.get('taskEstimate').textContent, /10 个不同搜索词/);
  await p.get('start').click();
  const { lastConfig, pendingConfig } = p.writes[0];
  assert.strictEqual(lastConfig.version, version);
  assert.strictEqual(lastConfig.selectedCities[0].name, '上海');
  assert.strictEqual(lastConfig.minSalaryK, 16);
  assert.deepStrictEqual(Array.from(pendingConfig.keywords), [...presets.general, '自定义']);
  assert.strictEqual(p.tabs.length, 1);
  const reopened = popup(lastConfig);
  await reopened.ready;
  assert.strictEqual(reopened.get('keywordPreset').value, 'general');
  assert.strictEqual(reopened.get('keywords').value, [...presets.general, '自定义'].join('\n'));
  assert.deepStrictEqual(reopened.tabs, []);
});
console.log('Popup UX copy and guidance tests passed.');
