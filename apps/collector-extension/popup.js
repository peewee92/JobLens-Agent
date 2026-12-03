const { VERSION, SEARCH_PAGE_LIMIT, DETAIL_PAGE_LIMIT, uniqueSearchKeywords, searchBudget } = BossJobFilterLib;
const MAX_SELECTED_CITIES = 20;
const DEFAULT_KEYWORD_PRESET = 'aiEngineering';
const KEYWORD_PRESETS = {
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
const DEFAULT_DETAIL_LIMIT = 8;
const POPUP_PANELS = ['Search', 'Settings', 'Quick', 'Results'];

const CITY_DATA = globalThis.BossCityData;
const el = id => document.getElementById(id);
const selectedCities = new Map();
let activeProvince = '湖北';
let recentCityCodes = [];
let lastJobLensImportId = null;
let searchReady = false;
let searchStarting = false;

function selectPopupPanel(active) {
  if (active !== 'Search' && !el('cityPicker').hidden) showCityPicker(false);
  for (const name of POPUP_PANELS) {
    const selected = name === active;
    const tab = el(`tab${name}`);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    el(`panel${name}`).hidden = !selected;
  }
  el(`tab${active}`).focus();
}

for (const [index, name] of POPUP_PANELS.entries()) {
  const tab = el(`tab${name}`);
  tab.addEventListener('click', () => selectPopupPanel(name));
  tab.addEventListener('keydown', event => {
    const last = POPUP_PANELS.length - 1;
    const next = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    selectPopupPanel(POPUP_PANELS[next]);
  });
}
el('openSettings').addEventListener('click', () => selectPopupPanel('Settings'));

function showCityPicker(open, restoreFocus = false) {
  const trigger = el('openCityPicker');
  trigger.setAttribute('aria-expanded', String(open));
  el('searchFields').hidden = open;
  el('searchActions').hidden = open;
  el('cityPicker').hidden = !open;
  if (open) el('citySearch').focus();
  else if (restoreFocus) trigger.focus();
}

function renderJobLensImportLink(importId) {
  lastJobLensImportId = typeof importId === 'string' && importId ? importId : null;
  el('openJobLensImport').hidden = !lastJobLensImportId;
}

function canonicalCity(raw) {
  if (!raw) return null;
  const city = CITY_DATA.byCode[String(raw.code || '')] || CITY_DATA.byName[String(raw.name || '')];
  return city ? { name: city.name, code: city.code, province: city.province } : null;
}

function setSelectedCities(cities) {
  selectedCities.clear();
  for (const raw of cities || []) {
    const city = canonicalCity(raw);
    if (city && selectedCities.size < MAX_SELECTED_CITIES) selectedCities.set(city.code, city);
  }
  renderAllCityUi();
}

function toggleCity(cityRaw) {
  const city = canonicalCity(cityRaw);
  if (!city) return;
  if (selectedCities.has(city.code)) {
    selectedCities.delete(city.code);
  } else if (selectedCities.size >= MAX_SELECTED_CITIES) {
    el('selectedCount').textContent = `最多同时选择 ${MAX_SELECTED_CITIES} 个城市。`;
    return;
  } else {
    selectedCities.set(city.code, city);
  }
  renderAllCityUi();
}

function cityButton(city, extraClass = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `city-button ${extraClass}`.trim();
  button.textContent = city.name;
  button.title = `${city.province} · BOSS 城市编码 ${city.code}`;
  button.dataset.code = city.code;
  const selected = selectedCities.has(city.code);
  if (selected) button.classList.add('selected');
  button.setAttribute('aria-pressed', String(selected));
  button.addEventListener('click', () => {
    const group = button.parentElement;
    const focused = document.activeElement === button;
    toggleCity(city);
    if (focused) group.querySelector(`[data-code="${city.code}"]`)?.focus();
  });
  return button;
}

function renderSelectedCities() {
  const container = el('selectedCities');
  container.textContent = '';
  if (!selectedCities.size) {
    const placeholder = document.createElement('span');
    placeholder.className = 'selected-placeholder';
    placeholder.textContent = '未选择城市；可仅运行“全国远程”。';
    container.appendChild(placeholder);
  } else {
    for (const city of selectedCities.values()) {
      const chip = document.createElement('span');
      chip.className = 'city-chip';
      const name = document.createElement('span');
      name.textContent = city.name;
      const province = document.createElement('small');
      province.textContent = city.province === city.name ? '' : city.province;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'chip-remove';
      remove.textContent = '×';
      remove.title = `移除${city.name}`;
      remove.addEventListener('click', () => {
        const focused = document.activeElement === remove;
        toggleCity(city);
        if (focused) el('openCityPicker').focus();
      });
      chip.append(name);
      if (province.textContent) chip.append(province);
      chip.append(remove);
      container.appendChild(chip);
    }
  }
  el('selectedCount').textContent = `已选 ${selectedCities.size}/${MAX_SELECTED_CITIES}`;
}

function renderHotCities() {
  const container = el('hotCities');
  container.textContent = '';
  for (const city of CITY_DATA.hotCities) container.appendChild(cityButton(city));
}

function renderRecentCities() {
  const recent = recentCityCodes
    .map(code => CITY_DATA.byCode[code])
    .filter(Boolean)
    .slice(0, 8);
  const section = el('recentSection');
  section.hidden = recent.length === 0;
  const container = el('recentCities');
  container.textContent = '';
  for (const city of recent) container.appendChild(cityButton(city));
}

function renderProvinceList() {
  const container = el('provinceList');
  container.textContent = '';
  for (const province of CITY_DATA.provinces) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'province-button';
    button.textContent = province.name;
    const selected = province.name === activeProvince;
    if (selected) button.classList.add('active');
    button.setAttribute('aria-pressed', String(selected));
    button.addEventListener('click', () => {
      const focused = document.activeElement === button;
      activeProvince = province.name;
      el('citySearch').value = '';
      renderProvinceList();
      renderCityList();
      if (focused) container.querySelector('.active')?.focus();
    });
    container.appendChild(button);
  }
}

function normalizedSearchText(value = '') {
  return String(value).trim().toLocaleLowerCase('zh-CN').replace(/[省市区县\s]/g, '');
}

function searchCities(query) {
  const normalized = normalizedSearchText(query);
  if (!normalized) return null;
  return CITY_DATA.cities.filter(city => {
    const haystacks = [city.name, city.province, ...(city.aliases || [])].map(normalizedSearchText);
    return haystacks.some(value => value.includes(normalized));
  });
}

function renderCityList() {
  const query = el('citySearch').value;
  const matches = searchCities(query);
  const province = CITY_DATA.provinces.find(item => item.name === activeProvince) || CITY_DATA.provinces[0];
  const cities = matches || province.cities;
  el('activeProvinceName').textContent = matches ? `搜索“${query.trim()}”` : province.name;
  el('cityResultCount').textContent = `${cities.length} 个城市`;
  el('provinceList').style.display = matches ? 'none' : '';
  el('cityList').parentElement.parentElement.style.gridTemplateColumns = matches ? '1fr' : '';

  const container = el('cityList');
  container.textContent = '';
  if (!cities.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-result';
    empty.textContent = '没有找到匹配城市';
    container.appendChild(empty);
    return;
  }
  for (const city of cities) container.appendChild(cityButton(city));
}

function currentSearchBudget(pagesPerQuery = Number(el('pagesPerQuery').value || 1)) {
  const keywordCount = uniqueSearchKeywords(el('keywords').value).length;
  const scopeCount = selectedCities.size + Number(el('remote').checked);
  const detailPages = el('detailMode').value === 'off' ? 0 : Number(el('detailLimit').value || 0);
  return { keywordCount, scopeCount, ...searchBudget(keywordCount, scopeCount, pagesPerQuery, detailPages) };
}

function canUseSinglePage(budget) {
  return searchReady && !searchStarting && budget.searchPages > SEARCH_PAGE_LIMIT && !currentSearchBudget(1).error;
}

function updateTaskEstimate() {
  const budget = currentSearchBudget();
  const { keywordCount, scopeCount, searchPages, detailPages, error } = budget;
  const recovery = el('useSinglePage');
  const restoreStartFocus = document.activeElement === recovery && !recovery.hidden && !error;
  const warning = keywordCount * scopeCount > SEARCH_PAGE_LIMIT
    ? `单轮最多搜索 ${SEARCH_PAGE_LIMIT} 页。每词只搜 1 页仍超限；请减少城市、关闭全国远程或删减词表。`
    : error;
  const estimate = el('taskEstimate');
  estimate.textContent = `预计：${keywordCount} 个不同搜索词 × ${scopeCount} 个范围，最多 ${searchPages} 个搜索页 + ${detailPages} 个详情页。${warning}`;
  estimate.classList.toggle('warning', Boolean(error));
  recovery.hidden = !canUseSinglePage(budget);
  el('start').disabled = !searchReady || searchStarting || Boolean(error);
  if (searchReady && !searchStarting) el('status').textContent = '';
  if (restoreStartFocus) el('start').focus();
  updateSearchGuidance();
}

function updateSearchGuidance() {
  const cityNames = [...selectedCities.values()].map(city => city.name);
  const remoteEnabled = el('remote').checked;
  const coverage = [];
  if (cityNames.length) coverage.push(`${cityNames.join('、')}的线下/本地岗位`);
  if (remoteEnabled) coverage.push('全国远程岗位（用「关键词 + 远程」搜）');
  const coverageSuffix = remoteEnabled
    ? '命中全国搜索不等于远程；没有办公证据或需要到岗的外地岗位不会进入远程结果。'
    : '不会包含未选择城市的岗位。';
  el('coverageSummary').textContent = `${coverage.length ? `本次会搜索：${coverage.join(' + ')}。` : '当前没有可执行的搜索范围。'}${coverageSuffix}`;

  const hints = [];
  const pages = Math.max(1, Number(el('pagesPerQuery').value || 1));
  const salary = Math.max(1, Number(el('minSalaryK').value || 1));
  const relevance = Math.max(0, Number(el('minRelevanceScore').value || 0));
  const recruiterActivityMaxDays = Math.max(0, Number(el('recruiterActivityMaxDays').value || 0));
  const detailLimit = Math.max(0, Number(el('detailLimit').value || 0));
  const salaryMetric = { minGte: '按最低值', midGte: '按中间值', maxGte: '按最高值' }[el('salaryMode').value] || '按最低值';
  const activity = recruiterActivityMaxDays ? `近 ${recruiterActivityMaxDays} 天` : '不限';
  el('filterSummary').textContent = `薪资门槛 ${salary}K（${salaryMetric}） · 每词 ${pages} 页 · 匹配分 ≥ ${relevance} · 招聘者活跃：${activity}`;

  if (cityNames.length === 0 && remoteEnabled) {
    hints.push('没有选择线下城市，现在只会留下全国远程岗位。');
  } else if (cityNames.length === 1) {
    hints.push(`线下岗位目前只搜 ${cityNames[0]}；如果也接受其他城市，需要手动添加城市。`);
  }
  if (pages <= 1) {
    hints.push('每个关键词只搜 1 页，覆盖会明显偏少；一般先试更贴近的关键词，再酌情加页。');
  }
  if (el('salaryMode').value === 'minGte') {
    hints.push(`当前按最低薪资严格过滤（门槛 ${salary}K）；例如门槛 13K 时，12–20K 也会被排除。`);
  }
  if (relevance >= 40) {
    hints.push(`搜索词匹配门槛 ${relevance} 分比较严格，可能漏掉标题写法不同但实际相关的岗位。`);
  } else if (relevance > 20) {
    hints.push(`搜索词匹配门槛 ${relevance} 分高于推荐值 20，结果会更少。`);
  }
  if (recruiterActivityMaxDays > 0) {
    hints.push(`只会排除能确认招聘者超过 ${recruiterActivityMaxDays} 天未活跃的岗位；活跃时间未知或无法确认在窗口内时保留，并标注“未核实”。`);
    if (el('detailMode').value === 'off') {
      hints.push('你关闭了详情补采；卡片没有招聘者活跃信息的岗位会直接保留为“未验证”，不再被过滤。');
    } else if (detailLimit < 20) {
      hints.push(`详情页上限只有 ${detailLimit}，招聘者活跃待确认岗位可能来不及全部核实，未核实的会保留为“未验证”。`);
    }
  }
  if (remoteEnabled && el('remotePolicy').value === 'cardOnly') {
    hints.push('全国远程目前只看列表卡片；详情里才写“可远程”的岗位可能被漏掉。');
  }
  if (remoteEnabled && el('remotePolicy').value === 'cardOrDetail' && el('detailMode').value === 'off') {
    hints.push('你关闭了详情补采，卡片没写清远程的岗位无法继续确认。');
  }
  if (remoteEnabled) {
    hints.push('全国远程会额外用「关键词 + 远程」搜一遍（BOSS 没有“只看远程”的链接参数），再按卡片/详情证据确认；结果通常明显少于城市搜索，不需要时关掉可省约一半采集时间。');
  }
  if (remoteEnabled && el('remotePolicy').value === 'cardOrDetail' && detailLimit < 20) {
    hints.push(`详情页上限只有 ${detailLimit}，较低时可能有远程候选来不及确认。`);
  }
  if (el('smartStop').value === 'true' && pages > 1) {
    hints.push('开启了“没有新岗位就提前停止”，遇到重复页时可能不会扫满你设置的页数。');
  }
  const exclusions = [
    el('excludePartTime').checked ? '兼职/日结' : '',
    el('excludeIntern').checked ? '实习' : '',
    el('excludeAssistant').checked ? '助理' : ''
  ].filter(Boolean);
  if (exclusions.length) hints.push(`已主动排除：${exclusions.join('、')}。`);
  if (!hints.length) hints.push('当前配置偏平衡；如果结果仍少，主要取决于 BOSS 的真实岗位供给和关键词本身。');

  const list = el('scarcityHints');
  list.textContent = '';
  for (const hint of hints) {
    const item = document.createElement('li');
    item.textContent = hint;
    list.appendChild(item);
  }
}

function renderAllCityUi() {
  renderSelectedCities();
  renderHotCities();
  renderRecentCities();
  renderProvinceList();
  renderCityList();
  updateTaskEstimate();
}

async function downloadData(filename, mime, text) {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url, filename, saveAs: true });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

function migratedCities(config) {
  if (Array.isArray(config?.selectedCities)) {
    return config.selectedCities.map(canonicalCity).filter(Boolean);
  }
  if (config?.scopes?.wuhan === false) return [];
  return [CITY_DATA.defaultCity];
}

async function loadState() {
  const { lastConfig, lastRun, recentCityCodes: storedRecent, lastJobLensImportId: storedImportId } = await chrome.storage.local.get([
    'lastConfig', 'lastRun', 'recentCityCodes', 'lastJobLensImportId'
  ]);
  const config = lastConfig || {};
  recentCityCodes = Array.isArray(storedRecent) ? storedRecent.filter(code => CITY_DATA.byCode[code]) : [];
  const savedKeywords = Array.isArray(config.keywords) ? config.keywords : null;
  const preset = Object.hasOwn(KEYWORD_PRESETS, config.keywordPreset) ? config.keywordPreset : DEFAULT_KEYWORD_PRESET;
  el('keywordPreset').value = preset;
  el('keywords').value = (savedKeywords || KEYWORD_PRESETS[preset]).join('\n');
  if (savedKeywords && config.version !== VERSION) {
    el('keywordAppendStatus').textContent = '已保留旧词和设置；选择方向后可点「填入本组」替换，不会自动追加。';
  }
  el('detailLimit').max = String(DETAIL_PAGE_LIMIT);
  setSelectedCities(migratedCities(config));
  el('remote').checked = config.scopes?.remote ?? false;
  el('minSalaryK').value = config.minSalaryK ?? 14;
  el('salaryMode').value = config.salaryMode || 'minGte';
  el('pagesPerQuery').value = config.pagesPerQuery ?? 1;
  el('remotePolicy').value = config.remotePolicy === 'cardOnly' ? 'cardOnly' : 'cardOrDetail';
  const currentDetailModes = config.version === '1.5.0' || /^1\.6\.\d+$/.test(config.version || '');
  el('detailMode').value = (config.version === VERSION || currentDetailModes) ? (config.detailMode || 'matched') : 'matched';
  el('detailLimit').value = config.detailLimit ?? DEFAULT_DETAIL_LIMIT;
  el('minRelevanceScore').value = config.minRelevanceScore ?? 20;
  el('recruiterActivityMaxDays').value = String(config.recruiterActivityMaxDays ?? 30);
  el('smartStop').value = String(config.smartStop ?? true);
  el('excludePartTime').checked = config.excludePartTime ?? true;
  el('excludeIntern').checked = config.excludeIntern ?? false;
  el('excludeAssistant').checked = config.excludeAssistant ?? false;
  activeProvince = [...selectedCities.values()][0]?.province || '湖北';
  searchReady = true;
  renderAllCityUi();
  renderJobLensImportLink(storedImportId);

  if (lastRun?.jobs) {
    const counts = lastRun.diagnostics?.counts;
    el('resultSummary').textContent = counts
      ? `上次：原始 ${counts.rawCards}，薪资解析 ${counts.salaryParsed}，字体解码 ${counts.salaryDecodedFromPua}，最终 ${counts.finalAfterCrossScopeDedupe}。`
      : `上次完成：${lastRun.jobs.length} 条。`;
  }
}

el('openCityPicker').addEventListener('click', () => showCityPicker(true));
for (const id of ['closeCityPicker', 'confirmCities']) {
  el(id).addEventListener('click', () => showCityPicker(false, true));
}
el('cityPicker').addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    showCityPicker(false, true);
  }
});
el('resetCities').addEventListener('click', () => {
  activeProvince = '湖北';
  el('citySearch').value = '';
  setSelectedCities([CITY_DATA.defaultCity]);
});
el('citySearch').addEventListener('input', renderCityList);
el('clearCitySearch').addEventListener('click', () => {
  el('citySearch').value = '';
  renderCityList();
  el('citySearch').focus();
});
el('keywords').addEventListener('input', () => {
  el('keywordAppendStatus').textContent = '';
  updateTaskEstimate();
});
el('useKeywordTemplate').addEventListener('click', () => {
  const preset = el('keywordPreset').value;
  const keywords = KEYWORD_PRESETS[preset] ?? KEYWORD_PRESETS[DEFAULT_KEYWORD_PRESET];
  el('keywords').value = keywords.join('\n');
  el('pagesPerQuery').value = 1;
  el('detailLimit').value = DEFAULT_DETAIL_LIMIT;
  el('keywordAppendStatus').textContent = `已填入本组 ${keywords.length} 个词；搜索范围不变，开始搜索时才保存。`;
  updateTaskEstimate();
});
el('useSinglePage').addEventListener('click', () => {
  if (!canUseSinglePage(currentSearchBudget())) return;
  el('pagesPerQuery').value = 1;
  updateTaskEstimate();
});
el('pagesPerQuery').addEventListener('input', updateTaskEstimate);
el('remote').addEventListener('change', updateTaskEstimate);
for (const id of [
  'minSalaryK', 'salaryMode', 'minRelevanceScore', 'recruiterActivityMaxDays', 'remotePolicy', 'detailMode',
  'detailLimit', 'smartStop', 'excludePartTime', 'excludeIntern', 'excludeAssistant'
]) {
  el(id).addEventListener(['minSalaryK', 'minRelevanceScore', 'detailLimit'].includes(id) ? 'input' : 'change', updateTaskEstimate);
}

el('start').addEventListener('click', async () => {
  if (!searchReady || searchStarting) return;
  const budget = currentSearchBudget();
  if (budget.error) {
    updateTaskEstimate();
    return;
  }
  searchStarting = true;
  el('start').disabled = true;
  el('status').textContent = '正在打开任务页…';

  const keywords = uniqueSearchKeywords(el('keywords').value);
  const cities = [...selectedCities.values()];
  const selectedCodes = cities.map(city => city.code);
  recentCityCodes = [...new Set([...selectedCodes, ...recentCityCodes])].slice(0, 12);
  const config = {
    version: VERSION,
    keywords,
    keywordPreset: el('keywordPreset').value,
    selectedCities: cities,
    scopes: { cities: cities.length > 0, remote: el('remote').checked },
    cityCodes: { nationwide: CITY_DATA.nationwide.code },
    cityDataVersion: CITY_DATA.version,
    minSalaryK: Number(el('minSalaryK').value || 14),
    salaryMode: el('salaryMode').value,
    pagesPerQuery: Number(el('pagesPerQuery').value || 1),
    remotePolicy: el('remotePolicy').value,
    detailMode: el('detailMode').value,
    detailLimit: budget.detailPages,
    minRelevanceScore: Number(el('minRelevanceScore').value || 0),
    recruiterActivityMaxDays: Number(el('recruiterActivityMaxDays').value || 0),
    smartStop: el('smartStop').value === 'true',
    excludePartTime: el('excludePartTime').checked,
    excludeIntern: el('excludeIntern').checked,
    excludeAssistant: el('excludeAssistant').checked,
    delayMinMs: 3500,
    delayMaxMs: 6500
  };

  let startupError = '无法保存搜索设置。当前草稿已保留，请重试。';
  try {
    await chrome.storage.local.set({ pendingConfig: config, lastConfig: config, recentCityCodes });
    startupError = '无法打开任务页。当前草稿已保留，请重试。';
    await chrome.tabs.create({ url: chrome.runtime.getURL('runner.html'), active: true });
    window.close();
  } catch {
    searchStarting = false;
    updateTaskEstimate();
    el('status').textContent = startupError;
  }
});

el('downloadCsv').addEventListener('click', async () => {
  const { lastRun } = await chrome.storage.local.get('lastRun');
  if (!lastRun?.csv) return void (el('resultStatus').textContent = '还没有可下载的结果。');
  await downloadData(lastRun.csvFilename || 'boss-job-filter.csv', 'text/csv', lastRun.csv);
});

el('downloadJson').addEventListener('click', async () => {
  const { lastRun } = await chrome.storage.local.get('lastRun');
  if (!lastRun?.json) return void (el('resultStatus').textContent = '还没有完整报告。');
  await downloadData(lastRun.jsonFilename || 'boss-job-filter-report.json', 'application/json', lastRun.json);
});

el('syncJobLens').addEventListener('click', async () => {
  const button = el('syncJobLens');
  const { lastRun } = await chrome.storage.local.get('lastRun');
  let report;
  try {
    report = JobLensSync.parseReport(lastRun);
  } catch (error) {
    el('resultStatus').textContent = error?.message || '还没有可同步的完整报告。';
    return;
  }

  button.disabled = true;
  el('resultStatus').textContent = '正在同步到本机 JobLens…';
  try {
    const result = await JobLensSync.syncReport(report);
    const importId = result?.importId;
    JobLensSync.buildImportDetailUrl(importId);
    await chrome.storage.local.set({ lastJobLensImportId: importId });
    renderJobLensImportLink(importId);
    el('resultStatus').textContent = `${JobLensSync.formatSyncResult(result)} 可直接查看这次导入。`;
  } catch (error) {
    el('resultStatus').textContent = `${error?.message || '同步失败。'} 可继续使用“完整报告”JSON 手工导入。`;
  } finally {
    button.disabled = false;
  }
});

el('openJobLensImport').addEventListener('click', async () => {
  if (!lastJobLensImportId) return;
  await chrome.tabs.create({ url: JobLensSync.buildImportDetailUrl(lastJobLensImportId), active: true });
});

el('downloadDiagnostics').addEventListener('click', async () => {
  const { lastRun } = await chrome.storage.local.get('lastRun');
  if (!lastRun?.diagnosticJson) return void (el('resultStatus').textContent = '还没有诊断文件。');
  await downloadData(lastRun.diagnosticFilename || 'boss-job-filter-diagnostics.json', 'application/json', lastRun.diagnosticJson);
});

el('downloadRequirementReview').addEventListener('click', async () => {
  const { lastRun } = await chrome.storage.local.get('lastRun');
  if (!lastRun?.requirementReviewJson) {
    return void (el('resultStatus').textContent = `还没有 Requirement 验收数据，请先用 v${VERSION} 重新采集。`);
  }
  await downloadData(
    lastRun.requirementReviewFilename || 'boss-job-filter-requirement-review.json',
    'application/json',
    lastRun.requirementReviewJson
  );
});

loadState().catch(() => {
  searchReady = false;
  el('start').disabled = true;
  el('status').textContent = '无法读取已保存的设置，请关闭弹窗后重新打开。';
});
