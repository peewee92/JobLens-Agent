(() => {
  'use strict';

  const VERSION = '1.6.11';
  const MAX_CAPTURED_DESCRIPTION_CHARS = 30_000;
  const SEARCH_PAGE_LIMIT = 32;
  const DETAIL_PAGE_LIMIT = 24;

  function uniqueSearchKeywords(input) {
    const values = Array.isArray(input) ? input : String(input ?? '').split(/\r?\n/);
    const seen = new Set();
    return values.map(clean).filter(word => {
      const key = word.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function searchBudget(keywordCount, scopeCount, pagesPerQuery, detailPages) {
    const searchPages = keywordCount * scopeCount * pagesPerQuery;
    const error = !keywordCount || !scopeCount ? '至少填一个搜索词，并选择城市或全国远程。'
      : !Number.isInteger(pagesPerQuery) || pagesPerQuery < 1 || pagesPerQuery > 10 ? '每词页数应为 1–10 的整数。'
      : searchPages > SEARCH_PAGE_LIMIT ? `单轮最多搜索 ${SEARCH_PAGE_LIMIT} 页；请减少关键词、范围或每词页数。`
      : !Number.isInteger(detailPages) || detailPages < 0 || detailPages > DETAIL_PAGE_LIMIT
        ? `单轮详情补采应为 0–${DETAIL_PAGE_LIMIT} 页。` : '';
    return { searchPages, detailPages, error };
  }

  function currentBossJobUrl(value) {
    try {
      const url = new URL(value);
      if (url.origin === 'https://www.zhipin.com' && !url.username && !url.password
          && /^\/job_detail\/[A-Za-z0-9~_-]{6,255}\.html$/.test(url.pathname)) {
        return url.origin + url.pathname;
      }
    } catch {
      // A tab without a readable URL is not a supported job detail page.
    }
    return '';
  }
  const PUA_ZERO = 0xE031;
  const PUA_NINE = 0xE03A;
  const CJK_RADICAL_FALLBACKS = Object.freeze({
    '⻓': '长'
  });

  const normalizeVisibleText = value => String(value ?? '')
    .replace(/[\u2E80-\u2FD5\uF900-\uFAFF]/g, character => (
      CJK_RADICAL_FALLBACKS[character] || character.normalize('NFKC')
    ))
    .replace(/[\u200B\u2060\uFEFF]/g, '');
  const clean = value => normalizeVisibleText(value).replace(/\s+/g, ' ').trim();

  function cleanMultiline(value) {
    return normalizeVisibleText(value)
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(line => line.replace(/[\t\u00A0 ]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function limitText(value, maxLength = 50000) {
    const text = clean(value);
    const limit = Math.max(0, Number(maxLength) || 0);
    if (!limit || text.length <= limit) return text;
    return `${text.slice(0, Math.max(0, limit - 1))}…`;
  }

  function limitMultilineText(value, maxLength = 50000) {
    const text = cleanMultiline(value);
    const limit = Math.max(0, Number(maxLength) || 0);
    if (!limit || text.length <= limit) return text;
    return `${text.slice(0, Math.max(0, limit - 1))}…`;
  }

  function normalizeStringList(value, options = {}) {
    const {
      separator = /\s*\|\s*/,
      maxItems = 128,
      maxItemLength = 160
    } = options;
    const queue = Array.isArray(value) ? [...value] : [value];
    const result = [];
    const seen = new Set();

    while (queue.length && result.length < maxItems) {
      const item = queue.shift();
      if (item == null || item === '') continue;
      if (Array.isArray(item) || item instanceof Set) {
        queue.unshift(...item);
        continue;
      }

      const raw = String(item);
      const parts = separator ? raw.split(separator) : [raw];
      for (const part of parts) {
        const normalized = limitText(part, maxItemLength);
        if (!normalized || seen.has(normalized)) continue;
        seen.add(normalized);
        result.push(normalized);
        if (result.length >= maxItems) break;
      }
    }
    return result;
  }

  function normalizeNumberList(value, maxItems = 500) {
    const queue = Array.isArray(value) ? [...value] : [value];
    const numbers = [];
    const seen = new Set();
    while (queue.length && numbers.length < maxItems) {
      const item = queue.shift();
      if (Array.isArray(item) || item instanceof Set) {
        queue.unshift(...item);
        continue;
      }
      const number = Number(item);
      if (!Number.isFinite(number) || number <= 0 || seen.has(number)) continue;
      seen.add(number);
      numbers.push(number);
    }
    return numbers.sort((a, b) => a - b);
  }

  function mergeSearchMetadata(previous = {}, next = {}) {
    const previousSource = Array.isArray(previous.searchKeywords) && previous.searchKeywords.length
      ? previous.searchKeywords
      : previous.searchKeyword;
    const nextSource = Array.isArray(next.searchKeywords) && next.searchKeywords.length
      ? next.searchKeywords
      : next.searchKeyword;
    const searchKeywords = normalizeStringList([previousSource, nextSource]);
    const pages = normalizeNumberList([
      previous.pages,
      previous.page,
      next.pages,
      next.page
    ]);
    return {
      searchKeywords,
      searchKeyword: searchKeywords.join(' | '),
      pages,
      page: pages.length ? pages[0] : 1
    };
  }

  // Existing formatting for non-salary text (e.g. numbered JD paragraphs).
  // Salary parsing must instead go through parseSalary and a verified map.
  function decodeBossTextWithNormalizer(value, normalizer) {
    return { text: normalizer(String(value ?? '').replace(/[\uE031-\uE03A\uFF10-\uFF19]/g, char => {
      const point = char.codePointAt(0);
      return String(point - (point <= PUA_NINE ? PUA_ZERO : 0xFF10));
    })) };
  }

  function decodeBossText(value) {
    return decodeBossTextWithNormalizer(value, clean);
  }

  function decodeBossMultilineText(value) {
    return decodeBossTextWithNormalizer(value, cleanMultiline);
  }

  function normalizeText(value) {
    return decodeBossText(value).text
      .replace(/[Ｋｋ]/g, 'K')
      .replace(/[－—–~～至]/g, '-')
      .replace(/[，,]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const SALARY_PATTERNS = [
    /\d+(?:\.\d+)?\s*K\s*-\s*\d+(?:\.\d+)?\s*K(?:\s*[·x×*]\s*\d{1,2}\s*薪)?/i,
    /\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*K(?:\s*[·x×*]\s*\d{1,2}\s*薪)?/i,
    /\d+(?:\.\d+)?\s*K(?:以上|起|\+)/i,
    /\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*万\s*\/\s*(?:月|个月|年|每年)/i,
    /年薪\s*\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*万/i,
    /\d+(?:\.\d+)?\s*-\s*\d+(?:\.\d+)?\s*千\s*\/\s*(?:月|个月)/i,
    /\d{4,6}\s*-\s*\d{4,6}\s*元\s*\/\s*(?:月|个月)/i,
    /\d+(?:\.\d+)?\s*K(?:\s*[·x×*]\s*\d{1,2}\s*薪)?/i,
    /\d+\s*-\s*\d+\s*元\s*\/\s*(?:天|日|时|小时|次)/i,
    /面议|薪资面谈|薪资详谈/
  ];

  function findSalaryInText(value = '') {
    const normalized = normalizeText(value);
    for (const pattern of SALARY_PATTERNS) {
      const match = normalized.match(pattern);
      if (match) return clean(match[0]);
    }
    return '';
  }

  function round2(value) {
    return Math.round(Number(value) * 100) / 100;
  }

  const PUA_PATTERN = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
  const PUA_DIGITS = Array.from({ length: 10 }, (_, i) => String.fromCodePoint(PUA_ZERO + i)).join('');

  function isSalaryDigitMap(map) {
    return !!map && Object.keys(map).length === 10
      && new Set([...PUA_DIGITS].map(char => map[char])).size === 10
      && [...PUA_DIGITS].every(char => typeof map[char] === 'string' && /^[0-9]$/.test(map[char]));
  }

  const amount = '(?:0|[1-9]\\d*)(?:\\.\\d+)?';
  const salaryFormats = [
    [new RegExp(`^(${amount})K?-(${amount})K$`, 'i'), 'monthlyK', 'K/月', 1],
    [new RegExp(`^(${amount})K(?:以上|起|\\+)$`, 'i'), 'monthlyK', 'K/月', 1, 'open'],
    [new RegExp(`^(${amount})K$`, 'i'), 'monthlyK', 'K/月', 1, 'fixed'],
    [new RegExp(`^(${amount})-(${amount})万/(?:月|个月)$`), 'monthlyK', '万/月', 10],
    [new RegExp(`^(${amount})-(${amount})千/(?:月|个月)$`), 'monthlyK', '千/月', 1],
    [new RegExp(`^(${amount})-(${amount})元/(?:月|个月)$`), 'monthlyK', '元/月', .001],
    [new RegExp(`^(${amount})-(${amount})万/(?:年|每年)$`), 'annualWan', '万/年', 10 / 12],
    [new RegExp(`^年薪(${amount})-(${amount})万(?:/(?:年|每年))?$`), 'annualWan', '万/年', 10 / 12]
  ];

  // Salary is a complete token from a scoped DOM source, not a substring of a card or JD.
  function parseSalary(value = '', digitMap) {
    const raw = clean(value);
    const hadPua = PUA_PATTERN.test(raw);
    const mapVerified = hadPua && isSalaryDigitMap(digitMap);
    const decodedRaw = mapVerified ? [...raw].map(char => digitMap[char] ?? char).join('') : raw;
    const unknownPua = [...new Set([...decodedRaw].filter(char => PUA_PATTERN.test(char)))];
    const decodedCount = mapVerified ? [...raw].filter(char => Object.hasOwn(digitMap, char)).length : 0;
    const normalized = decodedRaw.replace(/[０-９Ｋｋ．＋＊]/g, char => char.normalize('NFKC'))
      .replace(/(?<![\d,，.])\d{1,3}(?:[,，]\d{3})+(?![\d,，])/g, amount => amount.replace(/[,，]/g, ''))
      .replace(/[－—–~～至]/g, '-').replace(/\s+/g, '');
    const base = {
      raw, decodedRaw, normalized, decodedCount, hadPua, unknownPua,
      type: 'unknown', minK: null, maxK: null, months: null, sourceUnit: '',
      annualMinWan: null, annualMaxWan: null
    };
    if (!normalized || raw.length > 120 || unknownPua.length) return base;
    if (/^(面议|薪资面谈|薪资详谈)$/.test(normalized)) return { ...base, type: 'negotiable' };
    if (/^\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?元(?:\/(?:天|日|次)|每天)$/.test(normalized)) return { ...base, type: 'daily' };
    if (/^\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?元\/(?:时|小时)$/.test(normalized)) return { ...base, type: 'hourly' };

    const monthMatch = normalized.match(/[·x×*](\d{1,2})薪$/i);
    const months = monthMatch ? Number(monthMatch[1]) : null;
    if (months !== null && (months < 12 || months > 30)) return base;
    const salary = monthMatch ? normalized.slice(0, monthMatch.index) : normalized;
    for (const [pattern, type, sourceUnit, scale, shape] of salaryFormats) {
      const match = salary.match(pattern);
      if (!match) continue;
      const min = Number(match[1]) * scale;
      const max = shape === 'open' ? null : shape === 'fixed' ? min : Number(match[2]) * scale;
      if (!Number.isFinite(min) || min < 1 || min > 150
          || (max !== null && (!Number.isFinite(max) || max < min || max > 150))) return base;
      const minK = round2(min);
      const maxK = max === null ? null : round2(max);
      return {
        ...base, type, minK, maxK, months, sourceUnit,
        annualMinWan: round2(minK * (months ?? 12) / 10),
        annualMaxWan: maxK === null ? null : round2(maxK * (months ?? 12) / 10)
      };
    }
    return base;
  }

  function sameSalary(a, b) {
    return a.type === b.type && a.minK === b.minK && a.maxK === b.maxK
      && (a.months === b.months || a.months == null || b.months == null)
      && (a.minK !== null || a.normalized === b.normalized);
  }

  function resolveSalaryEvidence(primary = [], { title = '', tags = [] } = {}) {
    const titleText = String(title);
    const explicitTitle = [...titleText.matchAll(/[(（]([^()（）]+)[)）]|[|｜丨/／]\s*([^|｜丨/／()（）]+)$|(?:薪资|月薪)\s*[:：]\s*([^；;]+)$/g)]
      .flatMap(match => (match[1] ?? match[2] ?? `薪资：${match[3]}`).split(/[|｜丨]/));
    const secondary = [
      ...explicitTitle.map(text => ({ source: 'title', text })),
      ...tags.map(text => ({ source: 'tag', text }))
    ];
    const parse = item => ({ ...item, parsed: parseSalary(item.text, item.digitMap) });
    const candidates = primary.filter(item => clean(item.text)).map(parse);
    const marked = secondary.map(item => {
      const text = clean(item.text);
      const label = /^(?:薪资|月薪)[：:]\s*/;
      return { source: item.source, explicit: label.test(text), text: text.replace(label, '') };
    }).filter(item => !PUA_PATTERN.test(item.text)).map(parse).filter(item => item.parsed.minK !== null
      && (item.explicit || item.parsed.maxK !== item.parsed.minK));
    const encoded = candidates.find(item => item.parsed.hadPua);
    const verified = candidates.filter(item => item.parsed.type !== 'unknown');
    // A dedicated plaintext field outranks title/label hints; otherwise compare verified
    // visible salary against explicitly stated hints from the same job.
    const dedicatedPlain = verified.filter(item => !item.parsed.hadPua);
    const trusted = dedicatedPlain.length ? [...dedicatedPlain, ...verified.filter(item => item.parsed.hadPua)] : [...verified, ...marked];
    const chosen = trusted.reduce((best, item) => !best || (best.parsed.months == null && item.parsed.months != null) ? item : best, null);
    const conflict = chosen && trusted.find(item => !sameSalary(item.parsed, chosen.parsed));
    const evidence = {
      salaryOriginalText: clean((encoded || candidates[0])?.text).slice(0, 120),
      salaryHadPua: Boolean(encoded),
      salaryFontMaps: [...new Set(candidates.filter(item => item.parsed.decodedCount > 0)
        .map(item => [...PUA_DIGITS].map(char => item.digitMap[char]).join('')))]
    };
    if (!chosen || conflict) {
      const plain = conflict && [chosen, conflict].find(item => !item.parsed.hadPua);
      const other = plain === chosen ? conflict : chosen;
      return {
        ...evidence, salary: '', salarySource: 'none', salaryDecodeFailed: Boolean(candidates.length || conflict),
        salaryDecodeConflict: Boolean(conflict),
        ...(plain ? { salaryDecodeMismatch: { expected: plain.parsed.decodedRaw, actual: other.parsed.decodedRaw } } : {})
      };
    }
    const preferred = dedicatedPlain.find(item => sameSalary(item.parsed, chosen.parsed)
      && (item.parsed.months === chosen.parsed.months)) || chosen;
    return { ...evidence, salary: preferred.parsed.decodedRaw, salarySource: preferred.source, salaryDecodeFailed: false };
  }

  const REMOTE_HIRING = /(?:远程|线上|视频)\s*(?:视频\s*)?(?:面试|笔试|初试|复试|沟通|培训)|\bremote\s+interview\b/gi;
  const OPTIONAL_ONSITE = /(?:不需要?|不要求|不必|不用|无[需须]|免)\s*(?:定期|固定|每天|每周)?\s*(?:到岗|坐班|驻场|到办公室|到公司|(?:线下|现场)办公|现场工作)|(?:必须|需要?)?\s*(?:到公司|到场|线下|现场)(?:参加)?(?:面试|笔试|初试|复试)/g;
  const REMOTE_RESTRICTION = /(?:不支持|不接受|不允许|不提供|不开放|不可|不能|无法|拒绝|禁止|非|仅支持部分)\s*(?:(?:全|异地)?远程(?!面试|支持|部署|控制|运维|调试|服务|操作|监测)(?:办公|工作)?|(?:居家|在家|异地|线上)办公|异地|remote\b|wfh\b)|(?:必须|需要?|须|要求|仅限|每(?:周|月)|定期|其余时间|试用期|入职初期)[^，。；,;\n]{0,18}(?:到岗|坐班|驻场|到办公室|到公司|(?:线下|现场)办公|现场工作)|(?:本地|同城)(?:远程|居家)|(?:远程|居家)(?:办公|工作)?\s*[一二两三四五六七八九十\d]+[天日]|(?:混合办公|固定到岗|(?:线下|现场)办公为主|办公方式\s*[:：]\s*(?:线下|坐班|现场))/i;
  const REMOTE_UNCERTAIN = /(?:是否|能否|能不能)(?:支持|接受|可)?(?:异地)?远程|远程(?:办公|工作)?(?:需面议|面议|待定|另议|待确认|视情况|需审批)|(?:偶尔|应急|部分)远程办公|(?:仅限|限|只接受|要求)[^，。；,;\n]{0,12}(?:本地|同城|居住|常住)|(?:hybrid|onsite|on-site)\b/i;
  const WORK_OBJECT = '(?!软件|产品|平台|系统|项目|业务|设备|技术|方案|工具|能力|经验|功能)';
  const REMOTE_STRONG = new RegExp(`(?:全国远程|全远程|纯远程|完全远程|100%\\s*远程)(?=$|[\\s（()）/、·，,。:：;；+\\-]|办公|工作|岗位|开发工程师|招聘)|\\b(?:fully\\s+remote|remote\\s+only)\\b`, 'i');
  const REMOTE_WORK = new RegExp(`(?:远程(?:办公|工作)|(?:居家|在家|异地|线上)办公)${WORK_OBJECT}|工作地点不限|全国可办公|\\b(?:work\\s+from\\s+home|wfh)\\b`, 'i');
  const REMOTE_OFFER = /(?:可|支持|接受)(?:全|异地)?远程(?=$|[\s（()）/、·，,。:：;；+\-])|(?:工作地点|工作方式|办公方式)\s*[:：]\s*(?:远程|居家|不限地点)(?=$|[\s。；，,])/i;
  const REMOTE_TITLE_MARKER = /^(?:远程|居家远程)\s+|(?:[（(【/·、+\s-])(?:远程|remote|居家远程)(?=$|[）)】/·、+\s-])|远程(?:兼职|全职)|(?:全职|兼职)远程/i;
  const REMOTE_AREA = /^(?:不限地点|工作地点不限|远程|全国远程|全远程|远程办公|居家办公|异地办公|线上办公)$/i;

  function parseRecruiterActivity(value = '') {
    const text = clean(value);
    const match = text.match(/(刚刚活跃|今日活跃|昨日活跃|本周活跃|近两周活跃|本月活跃|近一个月活跃|\d+\s*(?:天|日)内活跃|\d+\s*(?:个)?月内活跃|半年内活跃|\d+\s*(?:个)?月前活跃|半年前活跃|\d+\s*年前活跃)/);
    const label = match?.[1] || '';
    if (!label) return { label: '', status: 'unknown', maxAgeDays: null, minAgeDays: null };
    if (label === '刚刚活跃' || label === '今日活跃') return { label, status: 'known', maxAgeDays: 1, minAgeDays: 0 };
    if (label === '昨日活跃') return { label, status: 'known', maxAgeDays: 2, minAgeDays: 1 };
    if (label === '本周活跃') return { label, status: 'known', maxAgeDays: 7, minAgeDays: 0 };
    if (label === '近两周活跃') return { label, status: 'known', maxAgeDays: 14, minAgeDays: 0 };
    if (label === '本月活跃' || label === '近一个月活跃') return { label, status: 'known', maxAgeDays: 30, minAgeDays: 0 };
    if (label === '半年内活跃') return { label, status: 'known', maxAgeDays: 180, minAgeDays: 0 };
    if (label === '半年前活跃') return { label, status: 'known', maxAgeDays: null, minAgeDays: 180 };

    const dayMatch = label.match(/(\d+)\s*(?:天|日)内活跃/);
    if (dayMatch) return { label, status: 'known', maxAgeDays: Number(dayMatch[1]), minAgeDays: 0 };
    const monthWithinMatch = label.match(/(\d+)\s*(?:个)?月内活跃/);
    if (monthWithinMatch) return { label, status: 'known', maxAgeDays: Number(monthWithinMatch[1]) * 30, minAgeDays: 0 };
    const monthBeforeMatch = label.match(/(\d+)\s*(?:个)?月前活跃/);
    if (monthBeforeMatch) return { label, status: 'known', maxAgeDays: null, minAgeDays: Number(monthBeforeMatch[1]) * 30 };
    const yearBeforeMatch = label.match(/(\d+)\s*年前活跃/);
    if (yearBeforeMatch) return { label, status: 'known', maxAgeDays: null, minAgeDays: Number(yearBeforeMatch[1]) * 365 };
    return { label, status: 'unknown', maxAgeDays: null, minAgeDays: null };
  }

  function recruiterActivityWithin(activityRaw, maxDays) {
    const threshold = Number(maxDays || 0);
    if (!threshold) return { matched: true, reason: 'disabled', activity: parseRecruiterActivity(activityRaw) };
    const activity = parseRecruiterActivity(activityRaw);
    if (activity.status !== 'known') return { matched: false, reason: 'unknown', activity };
    if (activity.minAgeDays != null && activity.minAgeDays > threshold) {
      return { matched: false, reason: 'stale', activity };
    }
    if (activity.maxAgeDays != null && activity.maxAgeDays <= threshold) {
      return { matched: true, reason: 'fresh', activity };
    }
    return { matched: false, reason: 'outside_window', activity };
  }

  function detectRemote(input = {}) {
    // Search scope, whole-card text and page text are provenance, not work arrangements.
    const fields = typeof input === 'string' ? { title: input } : {
      title: input.title, area: input.area, tags: input.tags, description: input.description
    };
    const sources = [];
    const restrictions = [];
    const uncertainties = [];
    let strong = false;
    for (const [key, value] of Object.entries(fields)) {
      const text = cleanMultiline(value).normalize('NFKC')
        .replace(REMOTE_HIRING, ' ').replace(OPTIONAL_ONSITE, ' ');
      if (!text) continue;
      if (REMOTE_RESTRICTION.test(text)) restrictions.push(key);
      if (REMOTE_UNCERTAIN.test(text)) uncertainties.push(key);
      const explicit = key === 'area' ? REMOTE_AREA.test(text) : REMOTE_STRONG.test(text);
      const offer = key !== 'area' && (REMOTE_WORK.test(text) || REMOTE_OFFER.test(text)
        || (key === 'title' && REMOTE_TITLE_MARKER.test(text))
        || (key === 'tags' && text.split(/\s*[/|,、]\s*/).some(tag => REMOTE_AREA.test(tag) || /^remote$/i.test(tag))));
      if (explicit || offer) sources.push(key);
      strong ||= explicit;
    }
    // The nationwide list must not turn a hybrid or required onsite arrangement into a remote job.
    if (restrictions.length) {
      return { matched: false, status: 'rejected', confidence: 'high', negative: true, evidence: restrictions };
    }
    if (uncertainties.length) {
      return { matched: false, status: 'unknown', confidence: 'low', negative: false, evidence: uncertainties };
    }
    if (sources.length) {
      return { matched: true, status: 'confirmed', confidence: strong ? 'high' : 'medium', negative: false, evidence: sources };
    }
    return { matched: false, status: 'unknown', confidence: 'low', negative: false, evidence: [] };
  }

  const JD_SECTION_SIGNAL = /(岗位职责|职位职责|工作职责|任职要求|任职资格|职位要求|岗位要求|工作内容|职责描述|你将负责|我们希望|我们需要|能力要求|技术要求|硬性要求)/i;
  const JD_LIST_SIGNAL = /(?:^|[\s\n])(?:\d{1,2}[.、]|[一二三四五六七八九十]+[、.])\s*[^\s]/m;
  const JD_RESPONSIBILITY_SIGNAL = /(?:^|[。；;\n])[^。；;\n]{0,24}(负责|主导|参与|设计|构建|开发|建设|优化|维护|推进|跟踪|协同|制定|实现|搭建|输出|解决|保障|研究|探索|集成|调研|管理)/gim;
  const JD_REQUIREMENT_SIGNAL = /(本科|硕士|博士|学历|专业优先|年以上|年(?:相关)?工作经验|熟悉|精通|掌握|具备|优先考虑|有[^\n。；;]{0,20}经验|能力要求|任职|职位要求|岗位要求|硬性要求|加分项|技术栈)/gi;
  const JD_PAGE_NOISE = /(BOSS直聘|BOSS\s*安全提示|竞争力分析|查看完整个人竞争力|职位搜索|投资者关系|求职技巧|猜你喜欢|推荐职位|更多职位|精选职位|看过该职位的人还看了|城市招聘|热门职位|推荐公司|热门企业|页面更新时间|企业服务热线|隐私政策|防骗指南|电子营业执照|人力资源服务许可证)/gi;
  const JD_START_MARKER = /(?:职位描述|岗位描述)[ \t]*[:：]?/i;
  const JD_STOP_MARKERS = [
    '认证资质',
    '竞争力分析',
    'BOSS 安全提示',
    '更多职位',
    '看过该职位的人还看了',
    '精选职位',
    '城市招聘',
    '页面更新时间',
    '企业服务热线',
    '职位搜索 BOSS直聘APP'
  ];
  const JD_RECRUITER_TAIL = /(?:^|\n)[^\n]{1,40}(?:先生|女士)?[ \t]*\n(?:刚刚|今日|本周|近两周|本月|\d+\s*月内)活跃(?:\n[\s\S]{0,160})?$/i;

  function extractJobDescriptionSegment(value = '') {
    const original = cleanMultiline(value);
    let text = original;
    let startMarker = '';
    let stopMarker = '';

    const startMatch = JD_START_MARKER.exec(text);
    if (startMatch) {
      startMarker = startMatch[0];
      text = text.slice(startMatch.index + startMatch[0].length);
    }

    let stopIndex = -1;
    for (const marker of JD_STOP_MARKERS) {
      const index = text.indexOf(marker);
      if (index < 80 || (stopIndex >= 0 && index >= stopIndex)) continue;
      stopIndex = index;
      stopMarker = marker;
    }
    if (stopIndex >= 0) text = text.slice(0, stopIndex);

    const recruiterTailMatch = JD_RECRUITER_TAIL.exec(text);
    if (recruiterTailMatch && recruiterTailMatch.index >= 80) {
      text = text.slice(0, recruiterTailMatch.index);
      stopMarker = 'recruiter_profile';
    }

    text = cleanMultiline(text)
      .replace(/^[】\]）)]+\s*/, '')
      .replace(/^(?:(?:下载App[^\n]{0,80})?\s*)?(?:微信扫码分享\s*)?(?:举\s*报|举报)?\s*/i, '')
      .replace(/\s+[\u4e00-\u9fa5A-Za-z·（）()]{1,30}\s+(?:刚刚活跃|今日活跃|本周活跃|近两周活跃|本月活跃)(?:\s|$)[\s\S]*$/i, '')
      .trim();

    return {
      text,
      sanitized: Boolean(startMarker || stopMarker || text !== original),
      startMarker,
      stopMarker
    };
  }

  function stableTextHash(value = '') {
    const text = String(value ?? '');
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return `fnv1a32:${hash.toString(16).padStart(8, '0')}`;
  }

  function assessDescriptionQuality(input = {}) {
    const description = cleanMultiline(input.description || '');
    const descriptionSource = clean(input.descriptionSource || '');
    const descriptionSelectorTrust = clean(input.descriptionSelectorTrust || '');
    const descriptionSanitized = Boolean(input.descriptionSanitized);
    const detailAttempted = Boolean(input.detailAttempted);
    const detailSucceeded = Boolean(input.detailSucceeded);
    const descriptionLength = description.length;
    const hasSectionSignal = JD_SECTION_SIGNAL.test(description);
    const hasListSignal = JD_LIST_SIGNAL.test(description);
    const responsibilitySignalCount = (description.match(JD_RESPONSIBILITY_SIGNAL) || []).length;
    const requirementSignalCount = (description.match(JD_REQUIREMENT_SIGNAL) || []).length;
    const hasRoleEvidenceSignal = hasSectionSignal
      || (responsibilitySignalCount >= 2 && requirementSignalCount >= 2)
      || (hasListSignal && (responsibilitySignalCount >= 5 || requirementSignalCount >= 4));
    const hasContentSignal = hasRoleEvidenceSignal;
    const noiseMatches = description.match(JD_PAGE_NOISE) || [];
    if (JD_RECRUITER_TAIL.test(description)) noiseMatches.push('recruiter_profile');
    const isBodyFallback = descriptionSource === 'body_fallback';
    const isBroadSelector = descriptionSelectorTrust === 'broad'
      || descriptionSource === 'selector:.job-detail-section'
      || descriptionSource === 'selector:.job-detail'
      || descriptionSource === 'selector:[class*="job-detail"]';
    const trustedSource = descriptionSelectorTrust === 'trusted' || (!isBroadSelector && !isBodyFallback);
    const sourceEligible = trustedSource || (isBroadSelector && descriptionSanitized);
    // Only carry concrete capture blockers across normalization and merges.
    const captureReasons = ['visible_description_folded', 'description_capture_limit'].filter(reason =>
      Array.isArray(input.requirementReviewIneligibilityReasons) && input.requirementReviewIneligibilityReasons.includes(reason)
    );
    const reasons = [...captureReasons];

    let descriptionQuality = 'unavailable';
    if (!detailAttempted) {
      descriptionQuality = 'card_only';
      reasons.push('detail_not_attempted', 'missing_full_jd');
    } else if (!detailSucceeded) {
      reasons.push('detail_fetch_failed', 'missing_full_jd');
    } else if (!description) {
      reasons.push('missing_description', 'missing_full_jd');
    } else if (captureReasons.length) {
      descriptionQuality = 'partial_jd';
      reasons.push('missing_full_jd');
    } else if (isBodyFallback) {
      descriptionQuality = descriptionLength >= 120 ? 'partial_jd' : 'unavailable';
      reasons.push('body_fallback_not_trusted', 'missing_full_jd');
    } else if (
      descriptionLength >= 180
      && noiseMatches.length === 0
      && hasContentSignal
      && sourceEligible
    ) {
      descriptionQuality = 'full_jd';
    } else if (descriptionLength >= 80) {
      descriptionQuality = 'partial_jd';
      if (descriptionLength < 180) reasons.push('description_too_short');
      if (noiseMatches.length > 0) reasons.push('page_noise_detected');
      if (!hasContentSignal) reasons.push('missing_job_evidence');
      if (isBroadSelector && !descriptionSanitized) reasons.push('broad_selector_not_sanitized');
      if (!sourceEligible) reasons.push('description_source_not_trusted');
      reasons.push('missing_full_jd');
    } else {
      reasons.push('description_too_short', 'missing_full_jd');
    }

    const requirementReviewEligible = descriptionQuality === 'full_jd';
    return {
      descriptionQuality,
      descriptionLength,
      descriptionHash: description ? stableTextHash(description) : '',
      descriptionHasSectionSignal: hasSectionSignal,
      descriptionHasContentSignal: hasContentSignal,
      descriptionHasRoleEvidenceSignal: hasRoleEvidenceSignal,
      descriptionResponsibilitySignalCount: responsibilitySignalCount,
      descriptionRequirementSignalCount: requirementSignalCount,
      descriptionNoiseCount: noiseMatches.length,
      requirementReviewEligible,
      requirementReviewIneligibilityReasons: requirementReviewEligible ? [] : [...new Set(reasons)]
    };
  }

  const CATEGORY_RULES = [
    ['FDE / 前线部署', /\bfde\b|前线部署/i],
    ['AI Agent / 智能体', /\bagent\b|智能体|多智能体|mcp/i],
    ['RAG / 知识库', /\brag\b|检索增强|知识库|向量检索/i],
    ['大模型 / LLM 应用', /大模型|\bllm\b|生成式\s*ai|aigc/i],
    ['AI 交付 / 实施', /(?:ai|大模型).{0,8}(交付|实施)|(交付|实施).{0,8}(?:ai|大模型)/i],
    ['AI 解决方案', /(?:ai|大模型).{0,8}解决方案|解决方案.{0,8}(?:ai|大模型)/i],
    ['AI 产品工程', /ai\s*产品工程|ai\s*product\s*engineer/i],
    ['AI 全栈 / 前端', /(?:ai|大模型).{0,8}(全栈|前端)|(全栈|前端).{0,8}(?:ai|大模型)/i],
    ['AI 应用开发', /(?:ai|大模型|llm).{0,10}(应用|开发|研发|工程师)|(应用|开发|研发).{0,10}(?:ai|大模型|llm)/i]
  ];

  const SKILL_RULES = [
    ['JavaScript', /\bjavascript\b|\bjs\b/i],
    ['TypeScript', /\btypescript\b|\bts\b/i],
    ['React', /\breact(?:\.js)?\b/i],
    ['Vue', /\bvue(?:\.js)?\b/i],
    ['Node.js', /\bnode(?:\.js)?\b/i],
    ['Electron', /\belectron\b/i],
    ['Python', /\bpython\b/i],
    ['Java', /\bjava\b/i],
    ['Go', /\bgolang\b|\bgo语言\b/i],
    ['FastAPI', /\bfastapi\b/i],
    ['Django', /\bdjango\b/i],
    ['LangChain', /\blangchain\b/i],
    ['LangGraph', /\blanggraph\b/i],
    ['LlamaIndex', /\bllamaindex\b/i],
    ['RAG', /\brag\b|检索增强/i],
    ['Agent', /\bagent\b|智能体/i],
    ['MCP', /\bmcp\b|model context protocol/i],
    ['Prompt Engineering', /prompt\s*engineering|提示词工程/i],
    ['向量数据库', /向量数据库|vector\s*database|milvus|qdrant|weaviate|pinecone|faiss/i],
    ['Elasticsearch', /elasticsearch|\bes\b/i],
    ['PostgreSQL', /postgresql|postgres/i],
    ['MySQL', /mysql/i],
    ['Redis', /redis/i],
    ['Docker', /docker|容器化/i],
    ['Kubernetes', /kubernetes|\bk8s\b/i],
    ['AWS', /\baws\b|amazon web services/i],
    ['Azure', /\bazure\b/i],
    ['阿里云', /阿里云/i],
    ['腾讯云', /腾讯云/i]
  ];

  function classifyCategory(job = {}) {
    const text = normalizeText([job.title, job.tags, job.rawText, job.description].filter(Boolean).join(' '));
    const categories = CATEGORY_RULES.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
    return categories.length ? categories : ['其他 AI 相关'];
  }

  function extractSkills(job = {}) {
    const text = normalizeText([
      job.title,
      job.tags,
      job.rawText,
      job.description
    ].filter(Boolean).join(' '));
    return SKILL_RULES.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  }

  const QUERY_ROLE_TERMS = [
    '设计', '开发', '工程师', '产品', '运营', '销售', '算法', '前端', '后端',
    '测试', '架构', '实施', '顾问', '经理', '总监', '研究', '教师', '老师'
  ];

  function compactRelevanceText(value) {
    return normalizeText(value || '')
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}\u3400-\u9FFF]+/gu, '');
  }

  function searchKeywordsForRelevance(job = {}) {
    return normalizeStringList([job.searchKeywords, job.searchKeyword], {
      separator: /\s*\|\s*/,
      maxItems: 128,
      maxItemLength: 200
    });
  }

  function searchIntentRelevance(job, title, full) {
    const compactTitle = compactRelevanceText(title);
    const compactFull = compactRelevanceText(full);
    let best = { score: 0, reason: '' };

    for (const keyword of searchKeywordsForRelevance(job)) {
      const normalizedKeyword = normalizeText(keyword).toLocaleLowerCase();
      const compactKeyword = compactRelevanceText(normalizedKeyword);
      if (!compactKeyword) continue;

      if (compactTitle.includes(compactKeyword)) {
        if (best.score < 70) best = { score: 70, reason: `标题直接命中搜索词：${keyword}` };
        continue;
      }

      const fullStack = /^(java|python)全栈开发(?:工程师)?$/.exec(compactKeyword);
      const javaVue = compactKeyword === 'javavue';
      const stackTitle = javaVue || fullStack?.[1] === 'java' ? /\bjava\b/i : /\bpython\b/i;
      const uiWork = /前端|\b(?:vue(?:\.js)?|react(?:\.js)?|typescript)\b/i;
      const stackEvidence = [job.tags, job.description].join(' ');
      const fullStackMatched = fullStack && (
        (stackTitle.test(title) && (/全栈/.test(title) || uiWork.test(title)
          || (/(开发|工程师)/.test(title) && uiWork.test(stackEvidence))))
        || (/全栈/.test(title) && stackTitle.test(stackEvidence))
      );
      if (fullStackMatched || (javaVue && stackTitle.test(title) && /\bvue[23]?\b/i.test([title, stackEvidence].join(' ')))
        || (compactKeyword === '全栈开发工程师' && /全栈(?:开发|工程师)/.test(title))
        || (compactKeyword === '前端开发工程师' && /前端(?:开发|工程师)/.test(title))
        || (compactKeyword === 'fde' && /前线部署/.test(title))) {
        if (best.score < 55) best = { score: 55, reason: `岗位证据命中搜索方向：${keyword}` };
        continue;
      }

      let componentMatched = false;
      for (const roleTerm of QUERY_ROLE_TERMS) {
        const compactRole = compactRelevanceText(roleTerm);
        if (!compactKeyword.endsWith(compactRole)) continue;
        const prefix = compactKeyword.slice(0, -compactRole.length);
        if (prefix.length >= 2 && compactTitle.includes(prefix) && compactTitle.includes(compactRole)) {
          componentMatched = true;
          break;
        }
      }
      if (componentMatched && best.score < 55) {
        best = { score: 55, reason: `标题命中搜索意图核心词：${keyword}` };
        continue;
      }

      if (compactFull.includes(compactKeyword) && best.score < 30) {
        best = { score: 30, reason: `卡片或详情命中搜索词：${keyword}` };
      }
    }
    return best;
  }

  function scoreRelevance(job = {}) {
    const title = normalizeText(job.title || '');
    const full = normalizeText([title, job.tags, job.rawText, job.description].filter(Boolean).join(' '));
    const keywords = searchKeywordsForRelevance(job);
    const searchIntent = searchIntentRelevance(job, title, full);
    let score = searchIntent.score;
    const reasons = searchIntent.reason ? [searchIntent.reason] : [];

    const aiTitleMatched = /(ai|人工智能|大模型|\bllm\b|\bagent\b|智能体|\brag\b|\bfde\b)/i.test(title);
    const aiFullMatched = !aiTitleMatched && /(ai|人工智能|大模型|\bllm\b|\bagent\b|智能体|\brag\b|\bfde\b)/i.test(full);
    if (aiTitleMatched) {
      score += 35;
      reasons.push('标题含 AI/大模型/Agent 等核心词');
    } else if (aiFullMatched) {
      score += 15;
      reasons.push('卡片或详情含 AI 核心词');
    }

    const categories = classifyCategory(job);
    const hasAiCategory = !categories.includes('其他 AI 相关');
    if (hasAiCategory) {
      score += Math.min(30, categories.length * 15);
      reasons.push(`命中分类：${categories.join('、')}`);
    }

    const hasSearchOrAiSignal = searchIntent.score > 0 || aiTitleMatched || aiFullMatched || hasAiCategory;
    if (hasSearchOrAiSignal && /(开发|研发|工程师|架构|解决方案|交付|实施|产品工程)/.test(title)) {
      score += 20;
      reasons.push('岗位形态与已命中的搜索/技术方向一致');
    }

    const nonDevelopmentPattern = /(销售|商务|运营|客服|数据标注|审核|行政|招聘|猎头)/;
    const explicitlyTargetsNonDevelopment = keywords.some(keyword => nonDevelopmentPattern.test(normalizeText(keyword)));
    if (!explicitlyTargetsNonDevelopment && nonDevelopmentPattern.test(title)) {
      score -= 60;
      reasons.push('标题偏离当前搜索方向（销售/商务/运营等）');
    }

    const juniorPattern = /(助理|实习|兼职)/;
    const explicitlyTargetsJunior = keywords.some(keyword => juniorPattern.test(normalizeText(keyword)));
    if (!explicitlyTargetsJunior && juniorPattern.test(title)) {
      score -= 15;
      reasons.push('标题含助理/实习/兼职');
    }
    return { score: Math.max(0, Math.min(100, score)), reasons, categories };
  }

  function employmentFlags(job = {}) {
    const text = normalizeText([job.title, job.tags, job.rawText].filter(Boolean).join(' '));
    return {
      partTime: /(兼职|日结|小时工)/.test(text),
      internship: /(实习|实习生|在校)/.test(text),
      assistant: /(助理|初级助理)/.test(text)
    };
  }

  globalThis.BossJobFilterLib = {
    currentBossJobUrl,
    VERSION,
    MAX_CAPTURED_DESCRIPTION_CHARS,
    SEARCH_PAGE_LIMIT,
    DETAIL_PAGE_LIMIT,
    uniqueSearchKeywords,
    searchBudget,
    clean,
    cleanMultiline,
    limitText,
    limitMultilineText,
    normalizeStringList,
    normalizeNumberList,
    mergeSearchMetadata,
    decodeBossText,
    decodeBossMultilineText,
    normalizeText,
    findSalaryInText,
    parseSalary,
    PUA_DIGITS,
    PUA_PATTERN,
    isSalaryDigitMap,
    sameSalary,
    resolveSalaryEvidence,
    detectRemote,
    parseRecruiterActivity,
    recruiterActivityWithin,
    extractJobDescriptionSegment,
    stableTextHash,
    assessDescriptionQuality,
    classifyCategory,
    extractSkills,
    scoreRelevance,
    employmentFlags
  };
})();
