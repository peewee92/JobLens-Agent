(() => {
  'use strict';

  const {
    VERSION,
    MAX_CAPTURED_DESCRIPTION_CHARS,
    clean,
    cleanMultiline,
    limitText,
    limitMultilineText,
    normalizeStringList,
    mergeSearchMetadata,
    parseSalary,
    detectRemote,
    parseRecruiterActivity,
    recruiterActivityWithin,
    assessDescriptionQuality,
    classifyCategory,
    extractSkills,
    scoreRelevance,
    employmentFlags,
    PUA_PATTERN,
    sameSalary,
    currentBossJobUrl
  } = globalThis.BossJobFilterLib;

  const REQUIREMENT_REVIEW_SAMPLE_SIZE = 20;
  const MAX_CONSECUTIVE_UNREAD_PAGES = 3;
  // 双方都有候选时，最多为待核实远程保留 10 次详情读取。
  const REMOTE_DETAIL_QUOTA = 10;

  const state = {
    aborted: false,
    jobs: [],
    jobTabId: null,
    config: null,
    lastRun: null,
    latestDiagnostic: null,
    pageStats: [],
    searchPageLimit: 0,
    searchStopReason: null,
    detailStats: {
      plannedAccepted: 0,
      plannedRemoteCandidates: 0,
      plannedSalaryChecks: 0,
      deferredAccepted: 0,
      attempted: 0,
      succeeded: 0,
      failed: 0,
      blocked: 0,
      stopReason: null
    }
  };

  const el = id => document.getElementById(id);

  function log(message) {
    const timestamp = new Date().toLocaleTimeString();
    const logElement = el('log');
    const next = `${logElement.textContent}[${timestamp}] ${limitText(message, 4000)}\n`;
    logElement.textContent = next.length > 200000 ? next.slice(-150000) : next;
    logElement.scrollTop = logElement.scrollHeight;
  }

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function randomDelay(config, multiplier = 1) {
    const min = Number(config.delayMinMs || 3500) * multiplier;
    const max = Math.max(min, Number(config.delayMaxMs || 6500) * multiplier);
    return Math.floor(min + Math.random() * (max - min + 1));
  }

  function selectedCitiesFromConfig(config = {}) {
    if (Array.isArray(config.selectedCities)) {
      return config.selectedCities
        .map((city, index) => ({
          name: limitText(city?.name, 80),
          code: limitText(city?.code, 20),
          province: limitText(city?.province, 80),
          order: index
        }))
        .filter(city => city.name && /^\d{9}$/.test(city.code))
        .slice(0, 20);
    }
    if (config.scopes?.wuhan) {
      return [{ name: '武汉', code: config.cityCodes?.wuhan || '101200100', province: '湖北', order: 0 }];
    }
    return [];
  }

  function normalizeRuntimeConfig(config = {}) {
    const selectedCities = selectedCitiesFromConfig(config);
    return {
      ...config,
      selectedCities,
      scopes: {
        ...config.scopes,
        cities: selectedCities.length > 0,
        remote: Boolean(config.scopes?.remote)
      },
      cityCodes: {
        ...config.cityCodes,
        nationwide: config.cityCodes?.nationwide || '100010000'
      },
      recruiterActivityMaxDays: Math.max(0, Number(config.recruiterActivityMaxDays ?? 0))
    };
  }

  function isRemoteJob(job = {}) {
    return job.scopeType === 'remote'
      || (Array.isArray(job.scopeTypes) && job.scopeTypes.includes('remote'))
      || job.scope === '全国远程';
  }

  function isCityJob(job = {}) {
    return job.scopeType === 'city'
      || (Array.isArray(job.scopeTypes) && job.scopeTypes.includes('city'))
      || (!isRemoteJob(job) && Boolean(job.cityName || job.scope));
  }

  // BOSS 不支持“只看远程”的链接参数（列表页是客户端路由，URL 不承载筛选项），
  // 所以「全国远程」范围改用「关键词 + 远程」去搜：这样进入结果集的岗位至少在
  // 标题/标签/正文里出现过“远程”，再交给 detectRemote 做证据判定。
  // 关键词本身已经含“远程/remote”时不重复追加。
  const REMOTE_QUERY_SUFFIX = ' 远程';

  function remoteQueryFor(keyword) {
    return /(远程|remote)/i.test(keyword) ? keyword : `${keyword}${REMOTE_QUERY_SUFFIX}`;
  }

  function buildTasks(configRaw) {
    const config = normalizeRuntimeConfig(configRaw);
    const tasks = [];
    for (const keyword of config.keywords) {
      for (const city of config.selectedCities) {
        tasks.push({
          scope: city.name,
          scopeType: 'city',
          cityName: city.name,
          provinceName: city.province,
          cityOrder: city.order,
          keyword,
          query: keyword,
          city: city.code
        });
      }
      if (config.scopes.remote) {
        tasks.push({
          scope: '全国远程',
          scopeType: 'remote',
          cityName: '',
          provinceName: '',
          cityOrder: 9999,
          keyword,
          query: remoteQueryFor(keyword),
          city: config.cityCodes.nationwide
        });
      }
    }
    return tasks;
  }

  // BOSS 的职位列表路由是 /web/geek/jobs（复数）。/web/geek/job 是旧地址，
  // 每翻一页都会先 302 到 /jobs 再补一个 _security_check=1_<时间戳> 参数，
  // 多一次跳转就多一次“页 2 拿回页 1 内容”的机会（实测 97 页里 32 页零新增）。
  // 远程办公等筛选条件不会出现在 URL 里（/web/geek/jobs 是客户端路由，
  // URL 参数不反映当前生效的筛选项），所以远程只能靠卡片/详情里的远程证据判断。
  const JOB_SEARCH_PATH = '/web/geek/jobs';
  const SEARCH_URL_TEMPLATE = `https://www.zhipin.com${JOB_SEARCH_PATH}?query={query}&city={city}&page={page}`;

  function makeUrl(task, pageNo) {
    const params = new URLSearchParams({
      query: task.query,
      city: task.city,
      page: String(pageNo)
    });
    return `https://www.zhipin.com${JOB_SEARCH_PATH}?${params.toString()}`;
  }

  function salaryPasses(salary, config) {
    const threshold = Number(config.minSalaryK || 14);
    if (!['monthlyK', 'annualWan'].includes(salary.type) || salary.minK == null) return false;
    if (config.salaryMode === 'maxGte') return (salary.maxK ?? salary.minK) >= threshold;
    if (config.salaryMode === 'midGte') {
      const midpoint = salary.maxK == null ? salary.minK : (salary.minK + salary.maxK) / 2;
      return midpoint >= threshold;
    }
    return salary.minK >= threshold;
  }

  const salaryMapSignatureOk = value => typeof value === 'string' && /^\d{10}$/.test(value) && new Set(value).size === 10;
  const validMapSignatures = values => normalizeStringList(values, { separator: null, maxItems: 20, maxItemLength: 40 })
    .filter(salaryMapSignatureOk);

  function salaryFields(raw) {
    const salary = parseSalary(raw.salaryDecodeFailed || raw.salaryDecodeConflict || raw.salaryDecodeMismatch ? '' : raw.salary);
    const valid = salary.type !== 'unknown';
    return {
      salary: valid ? limitText(salary.decodedRaw, 120) : '',
      salarySource: valid ? limitText(raw.salarySource || 'text', 120) : 'none',
      salaryMinK: salary.minK,
      salaryMaxK: salary.maxK,
      salaryType: salary.type,
      salarySourceUnit: salary.sourceUnit,
      salaryMonths: salary.months,
      annualMinWan: salary.annualMinWan,
      annualMaxWan: salary.annualMaxWan,
      salaryOriginalText: limitText(raw.salaryOriginalText || raw.salary, 120),
      salaryHadPua: Boolean(raw.salaryHadPua || salary.hadPua || PUA_PATTERN.test(raw.salaryOriginalText || '')),
      salaryFontMaps: validMapSignatures(raw.salaryFontMaps),
      salaryDecodeFailed: !valid && Boolean(raw.salaryDecodeFailed || raw.salaryDecodeConflict || raw.salaryDecodeMismatch || clean(raw.salary)),
      salaryDecodeConflict: Boolean(raw.salaryDecodeConflict || raw.salaryDecodeMismatch),
      salaryDecodeMismatch: raw.salaryDecodeMismatch ? {
        expected: limitText(raw.salaryDecodeMismatch.expected, 120),
        actual: limitText(raw.salaryDecodeMismatch.actual, 120)
      } : null
    };
  }

  function mergeSalary(previousRaw, nextRaw) {
    const previous = salaryFields(previousRaw);
    const next = salaryFields(nextRaw);
    const disagree = previous.salary && next.salary
      && !sameSalary(parseSalary(previous.salary), parseSalary(next.salary));
    const preferNext = next.salary
      ? !previous.salary || (previous.salaryMonths == null && next.salaryMonths != null)
      : !previous.salary && !previous.salaryDecodeFailed;
    const preferred = preferNext ? next : previous;
    const conflict = previous.salaryDecodeConflict || next.salaryDecodeConflict || Boolean(disagree);
    const mismatch = previous.salaryDecodeMismatch || next.salaryDecodeMismatch
      || (disagree ? { expected: previous.salary, actual: next.salary } : null);
    return {
      ...salaryFields({
        ...preferred,
        salaryDecodeConflict: conflict,
        salaryDecodeMismatch: mismatch
      }),
      salaryOriginalText: [preferred, previous, next].find(item => PUA_PATTERN.test(item.salaryOriginalText))?.salaryOriginalText
        || preferred.salaryOriginalText,
      salaryHadPua: previous.salaryHadPua || next.salaryHadPua,
      salaryFontMaps: validMapSignatures([...previous.salaryFontMaps, ...next.salaryFontMaps])
    };
  }

  function normalizeJob(raw = {}) {
    const remote = detectRemote(raw);
    const relevance = scoreRelevance(raw);
    const flags = employmentFlags(raw);
    const skills = [...new Set([...(raw.skills || []), ...extractSkills(raw)])].slice(0, 128);
    const searchMeta = mergeSearchMetadata({}, raw);
    const scopes = normalizeStringList(raw.scope, {
      separator: /\s*\/\s*/,
      maxItems: 24,
      maxItemLength: 80
    });
    const inferredScopeType = raw.scopeType || (scopes.includes('全国远程') ? 'remote' : 'city');
    const scopeTypes = normalizeStringList([raw.scopeTypes, inferredScopeType], {
      separator: null,
      maxItems: 4,
      maxItemLength: 20
    });
    const searchCities = normalizeStringList([
      raw.searchCities,
      inferredScopeType === 'city' ? (raw.cityName || scopes.filter(scope => scope !== '全国远程')) : []
    ], { separator: null, maxItems: 20, maxItemLength: 80 });
    const searchCityCodes = normalizeStringList([
      raw.searchCityCodes,
      inferredScopeType === 'city' ? (raw.cityCode || '') : ''
    ], { separator: null, maxItems: 20, maxItemLength: 20 });
    const searchProvinces = normalizeStringList([
      raw.searchProvinces,
      inferredScopeType === 'city' ? (raw.provinceName || '') : ''
    ], { separator: null, maxItems: 20, maxItemLength: 80 });
    const detailAttempted = Boolean(raw.detailAttempted);
    const detailSucceeded = Boolean(raw.detailSucceeded);
    const capturedDescription = cleanMultiline(raw.description);
    const description = capturedDescription.slice(0, MAX_CAPTURED_DESCRIPTION_CHARS);
    const descriptionSource = limitText(raw.descriptionSource, 300);
    const descriptionSelectorTrust = limitText(raw.descriptionSelectorTrust, 40);
    const descriptionSanitized = Boolean(raw.descriptionSanitized);
    const descriptionStartMarker = limitText(raw.descriptionStartMarker, 80);
    const descriptionStopMarker = limitText(raw.descriptionStopMarker, 80);
    const quality = assessDescriptionQuality({
      description,
      descriptionSource,
      descriptionSelectorTrust,
      descriptionSanitized,
      requirementReviewIneligibilityReasons: capturedDescription.length > description.length
        ? [...(Array.isArray(raw.requirementReviewIneligibilityReasons) ? raw.requirementReviewIneligibilityReasons : []),
          'description_capture_limit']
        : raw.requirementReviewIneligibilityReasons,
      detailAttempted,
      detailSucceeded
    });
    const sourceUrl = limitText(String(raw.sourceUrl || raw.url || '').split('?')[0], 2000);
    const recruiterActivity = parseRecruiterActivity(raw.recruiterActive || '');

    return {
      ...raw,
      scope: scopes.join('/'),
      scopeType: inferredScopeType,
      scopeTypes,
      cityName: limitText(raw.cityName || searchCities[0], 80),
      provinceName: limitText(raw.provinceName || searchProvinces[0], 80),
      cityCode: limitText(raw.cityCode || searchCityCodes[0], 20),
      cityOrder: Number.isFinite(Number(raw.cityOrder)) ? Number(raw.cityOrder) : 9999,
      searchCities,
      searchCityCodes,
      searchProvinces,
      searchKeyword: searchMeta.searchKeyword,
      searchKeywords: searchMeta.searchKeywords,
      title: limitText(raw.title, 300),
      ...salaryFields(raw),
      area: limitText(raw.area, 200),
      company: limitText(raw.company, 200),
      experience: limitText(raw.experience, 80),
      education: limitText(raw.education, 80),
      tags: limitText(raw.tags, 1500),
      remoteMatched: remote.matched,
      remoteStatus: remote.status,
      remoteConfidence: remote.confidence,
      remoteEvidence: normalizeStringList(remote.evidence, { separator: null, maxItems: 16, maxItemLength: 80 }),
      recruiterActive: recruiterActivity.label,
      recruiterActivityStatus: recruiterActivity.status,
      recruiterActivityMaxAgeDays: recruiterActivity.maxAgeDays,
      recruiterActivityMinAgeDays: recruiterActivity.minAgeDays,
      categories: relevance.categories,
      relevanceScore: relevance.score,
      relevanceReasons: relevance.reasons,
      skills,
      employmentFlags: flags,
      source: raw.source || 'boss_zhipin',
      sourceUrl,
      sourceVersion: raw.sourceVersion || VERSION,
      url: sourceUrl,
      page: searchMeta.page,
      pages: searchMeta.pages,
      collectedAt: raw.collectedAt || new Date().toISOString(),
      firstSeenAt: raw.firstSeenAt || raw.collectedAt || new Date().toISOString(),
      lastSeenAt: raw.lastSeenAt || raw.collectedAt || new Date().toISOString(),
      hitCount: Math.max(1, Number(raw.hitCount || 1)),
      detailAttempted,
      detailSucceeded,
      detailError: limitText(raw.detailError, 1000),
      description,
      descriptionSource,
      descriptionSelectorTrust,
      descriptionSanitized,
      descriptionStartMarker,
      descriptionStopMarker,
      descriptionQuality: quality.descriptionQuality,
      descriptionLength: quality.descriptionLength,
      descriptionHash: quality.descriptionHash,
      descriptionHasSectionSignal: quality.descriptionHasSectionSignal,
      descriptionHasContentSignal: quality.descriptionHasContentSignal,
      descriptionHasRoleEvidenceSignal: quality.descriptionHasRoleEvidenceSignal,
      descriptionResponsibilitySignalCount: quality.descriptionResponsibilitySignalCount,
      descriptionRequirementSignalCount: quality.descriptionRequirementSignalCount,
      descriptionNoiseCount: quality.descriptionNoiseCount,
      requirementReviewEligible: quality.requirementReviewEligible,
      requirementReviewIneligibilityReasons: quality.requirementReviewIneligibilityReasons,
      detailText: limitMultilineText(raw.detailText, 50000),
      originalRawText: limitText(raw.originalRawText, 20000),
      rawText: limitText(raw.rawText, 20000)
    };
  }

  function chooseRicherText(previousValue, nextValue, maxLength) {
    const previous = limitText(previousValue, maxLength);
    const next = limitText(nextValue, maxLength);
    if (!previous) return next;
    if (!next) return previous;
    return next.length > previous.length ? next : previous;
  }

  function chooseRicherMultilineText(previousValue, nextValue, maxLength) {
    const previous = limitMultilineText(previousValue, maxLength);
    const next = limitMultilineText(nextValue, maxLength);
    if (!previous) return next;
    if (!next) return previous;
    return next.length > previous.length ? next : previous;
  }

  function mergeJobs(previousRaw, nextRaw) {
    const previous = normalizeJob(previousRaw);
    const next = normalizeJob(nextRaw);
    const searchMeta = mergeSearchMetadata(previous, next);
    const scopes = normalizeStringList([previous.scope, next.scope], {
      separator: /\s*\/\s*/,
      maxItems: 24,
      maxItemLength: 80
    });
    const scopeTypes = normalizeStringList([previous.scopeTypes, next.scopeTypes], {
      separator: null, maxItems: 4, maxItemLength: 20
    });
    const searchCities = normalizeStringList([previous.searchCities, next.searchCities], {
      separator: null, maxItems: 20, maxItemLength: 80
    });
    const searchCityCodes = normalizeStringList([previous.searchCityCodes, next.searchCityCodes], {
      separator: null, maxItems: 20, maxItemLength: 20
    });
    const searchProvinces = normalizeStringList([previous.searchProvinces, next.searchProvinces], {
      separator: null, maxItems: 20, maxItemLength: 80
    });

    const descriptionRank = job => !job.description ? 0 : job.requirementReviewEligible
      ? (job.descriptionSelectorTrust === 'trusted' ? 4 : 3)
      : (job.descriptionSelectorTrust === 'trusted' ? 2 : 1);
    const preferredDescription = descriptionRank(next) > descriptionRank(previous)
      || (descriptionRank(next) === descriptionRank(previous) && next.description.length > previous.description.length)
      ? next : previous;
    const merged = {
      ...previous,
      ...Object.fromEntries(Object.entries(next).filter(([, value]) => (
        value !== '' && value != null && !(Array.isArray(value) && value.length === 0)
      ))),
      ...searchMeta,
      scope: scopes.join('/'),
      scopeType: scopeTypes.length === 1 ? scopeTypes[0] : (next.scopeType || previous.scopeType),
      scopeTypes,
      searchCities,
      searchCityCodes,
      searchProvinces,
      cityName: searchCities[0] || next.cityName || previous.cityName || '',
      provinceName: searchProvinces[0] || next.provinceName || previous.provinceName || '',
      cityCode: searchCityCodes[0] || next.cityCode || previous.cityCode || '',
      cityOrder: Math.min(Number(previous.cityOrder ?? 9999), Number(next.cityOrder ?? 9999)),
      ...mergeSalary(previous, next),
      remoteMatched: previous.remoteMatched || next.remoteMatched,
      recruiterActive: next.recruiterActive || previous.recruiterActive,
      detailAttempted: previous.detailAttempted || next.detailAttempted,
      detailSucceeded: previous.detailSucceeded || next.detailSucceeded,
      // Recompute from the surviving card and description, not discarded versions.
      skills: [],
      categories: normalizeStringList([previous.categories, next.categories], { separator: null, maxItems: 32, maxItemLength: 100 }),
      description: preferredDescription.description,
      descriptionSource: preferredDescription.descriptionSource,
      descriptionSelectorTrust: preferredDescription.descriptionSelectorTrust,
      descriptionSanitized: preferredDescription.descriptionSanitized,
      descriptionStartMarker: preferredDescription.descriptionStartMarker,
      descriptionStopMarker: preferredDescription.descriptionStopMarker,
      requirementReviewIneligibilityReasons: preferredDescription.requirementReviewIneligibilityReasons,
      detailCollectedAt: preferredDescription.detailCollectedAt || '',
      detailError: preferredDescription.detailError,
      detailText: chooseRicherMultilineText(previous.detailText, next.detailText, 50000),
      rawText: chooseRicherText(previous.rawText, next.rawText, 20000),
      originalRawText: chooseRicherText(previous.originalRawText, next.originalRawText, 20000),
      firstSeenAt: previous.firstSeenAt || previous.collectedAt || next.firstSeenAt || next.collectedAt,
      lastSeenAt: next.lastSeenAt || next.collectedAt || previous.lastSeenAt || previous.collectedAt,
      hitCount: Math.min(1000000, Number(previous.hitCount || 1) + Number(next.hitCount || 1))
    };
    return normalizeJob(merged);
  }

  function reconcileJobSalaries(jobs) {
    const byUrl = new Map();
    for (const job of jobs) {
      if (job.url) byUrl.set(job.url, mergeSalary(byUrl.get(job.url) || {}, job));
    }
    return jobs.map(job => job.url ? { ...job, ...byUrl.get(job.url) } : job);
  }

  function dedupe(jobs, preserveScope = false) {
    const map = new Map();
    for (const raw of jobs) {
      const job = normalizeJob(raw);
      const baseKey = job.url || `${job.title}|${job.company}|${job.area}|${job.salary}`;
      const scopedIdentity = `${job.scopeType}|${job.cityCode || job.scope}`;
      const key = preserveScope ? `${baseKey}|${scopedIdentity}` : baseKey;
      map.set(key, map.has(key) ? mergeJobs(map.get(key), job) : job);
    }
    return [...map.values()];
  }

  // 卡片地点出现“城市·区·商圈”或纯城市名，说明这是一个到岗岗位；
  // 只有在完全没有远程正向证据时才会用到这个判断，用来解释“全国远程”范围为什么落空。
  function isOnsiteArea(area = '') {
    const text = clean(area);
    if (!text) return false;
    if (/(远程|全国|不限|线上|居家|在家|异地)/.test(text)) return false;
    return /^[\u4e00-\u9fa5]{2,}(?:[\s·]|$)/.test(text);
  }

  function activityUnverified(decision) {
    return decision.reason === 'unknown' || decision.reason === 'outside_window';
  }

  function classify(jobRaw, config, phase = 'final') {
    const job = normalizeJob(jobRaw);
    const salary = parseSalary(job.salary);
    const remote = detectRemote(job);
    const flags = job.employmentFlags || employmentFlags(job);
    const recruiterActivityMaxDays = Math.max(0, Number(config.recruiterActivityMaxDays || 0));
    const recruiterActivity = recruiterActivityWithin(job.recruiterActive, recruiterActivityMaxDays);
    const recruiterActivityUnverified = activityUnverified(recruiterActivity);
    job.recruiterActivityUnverified = recruiterActivityUnverified;

    if (phase !== 'salary-detail' && (!['monthlyK', 'annualWan'].includes(salary.type) || salary.minK == null)) {
      return { keep: false, pendingDetail: false, reason: '薪资无法解析', job, salary, remote };
    }
    if (phase !== 'salary-detail' && !salaryPasses(salary, config)) {
      return { keep: false, pendingDetail: false, reason: '薪资低于阈值', job, salary, remote };
    }
    if (Number(config.minRelevanceScore || 0) > job.relevanceScore) {
      return { keep: false, pendingDetail: false, reason: '岗位相关度低于阈值', job, salary, remote };
    }
    if (config.excludePartTime && flags.partTime) {
      return { keep: false, pendingDetail: false, reason: '排除兼职岗位', job, salary, remote };
    }
    if (config.excludeIntern && flags.internship) {
      return { keep: false, pendingDetail: false, reason: '排除实习岗位', job, salary, remote };
    }
    if (config.excludeAssistant && flags.assistant) {
      return { keep: false, pendingDetail: false, reason: '排除助理岗位', job, salary, remote };
    }

    if (recruiterActivity.reason === 'stale') {
      const reason = `招聘者超过${recruiterActivityMaxDays}天未活跃`;
      return { keep: false, pendingDetail: false, reason, job, salary, remote, recruiterActivity };
    }

    // 全国范围仍需卡片或正文证据；活跃度未核实不单独占用详情名额。
    if (isRemoteJob(job) && config.remotePolicy === 'cardOrDetail' && !remote.matched && remote.status !== 'rejected'
      && (phase === 'initial' || phase === 'salary-detail') && config.detailMode !== 'off') {
      return {
        keep: false,
        pendingDetail: true,
        reason: isOnsiteArea(job.area) ? '待详情页确认远程（卡片为线下城市）' : '待详情页确认远程',
        job,
        salary,
        remote,
        recruiterActivity
      };
    }

    if (isCityJob(job) && !isRemoteJob(job)) {
      return { keep: true, pendingDetail: false, reason: '通过', job, salary, remote, recruiterActivity, recruiterActivityUnverified };
    }

    if (isRemoteJob(job)) {
      if (config.remotePolicy === 'loose') {
        return {
          keep: true,
          pendingDetail: false,
          reason: remote.matched ? '通过' : '宽松保留待人工确认',
          job,
          salary,
          remote,
          recruiterActivity,
          recruiterActivityUnverified
        };
      }
      if (remote.matched) {
        return { keep: true, pendingDetail: false, reason: '通过', job, salary, remote, recruiterActivity, recruiterActivityUnverified };
      }
      if (remote.status === 'rejected') {
        return { keep: false, pendingDetail: false, reason: '明确不支持远程', job, salary, remote, recruiterActivity };
      }
      if (config.remotePolicy === 'cardOrDetail' && !job.detailAttempted) {
        return { keep: false, pendingDetail: false, reason: '未识别远程标记（详情未补采）', job, salary, remote, recruiterActivity };
      }
      if (config.remotePolicy === 'cardOrDetail' && !job.detailSucceeded) {
        return { keep: false, pendingDetail: false, reason: '未识别远程标记（详情读取失败）', job, salary, remote, recruiterActivity };
      }
      return { keep: false, pendingDetail: false, reason: '未识别到远程标记', job, salary, remote, recruiterActivity };
    }

    return { keep: false, pendingDetail: false, reason: '未知搜索范围', job, salary, remote };
  }

  function countBy(items, getter) {
    const counts = {};
    for (const item of items) {
      const values = getter(item);
      for (const value of (Array.isArray(values) ? values : [values])) {
        const key = clean(value || '未知');
        counts[key] = (counts[key] || 0) + 1;
      }
    }
    return counts;
  }

  function uniqueJobsByUrl(items) {
    const map = new Map();
    for (const job of items) {
      const key = job.sourceUrl || job.url || `${job.title}|${job.company}|${job.descriptionHash}`;
      const previous = map.get(key);
      if (!previous || (!previous.requirementReviewEligible && job.requirementReviewEligible)) map.set(key, job);
    }
    return [...map.values()];
  }

  function normalizeDescriptionForDiversity(value = '') {
    return String(value ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '')
      .slice(0, 10_000);
  }

  function descriptionShingles(value = '', size = 5) {
    const text = normalizeDescriptionForDiversity(value);
    if (!text) return new Set();
    if (text.length <= size) return new Set([text]);
    const result = new Set();
    for (let index = 0; index <= text.length - size; index += 1) {
      result.add(text.slice(index, index + size));
    }
    return result;
  }

  function descriptionSimilarity(left = '', right = '') {
    const leftSet = descriptionShingles(left);
    const rightSet = descriptionShingles(right);
    if (!leftSet.size && !rightSet.size) return 1;
    if (!leftSet.size || !rightSet.size) return 0;
    let intersection = 0;
    for (const item of leftSet) if (rightSet.has(item)) intersection += 1;
    return intersection / (leftSet.size + rightSet.size - intersection);
  }

  function selectDistinctRequirementReviewJobs(eligibleJobs, threshold = 0.82) {
    const distinctJobs = [];
    const excludedNearDuplicates = [];
    for (const job of eligibleJobs) {
      const duplicate = distinctJobs
        .map(candidate => ({ candidate, similarity: descriptionSimilarity(job.description, candidate.description) }))
        .find(item => item.similarity >= threshold);
      if (duplicate) {
        excludedNearDuplicates.push({
          url: job.url,
          title: job.title,
          company: job.company,
          duplicateOfUrl: duplicate.candidate.url,
          duplicateOfTitle: duplicate.candidate.title,
          similarity: Math.round(duplicate.similarity * 10_000) / 10_000
        });
        continue;
      }
      distinctJobs.push(job);
    }
    return { distinctJobs, excludedNearDuplicates };
  }

  function salaryBand(job) {
    const value = Number(job.salaryMinK);
    if (!Number.isFinite(value)) return '无法解析';
    if (value < 14) return '<14K';
    if (value < 20) return '14–19K';
    if (value < 30) return '20–29K';
    if (value < 40) return '30–39K';
    return '40K+';
  }

  function detailCoverage() {
    const { plannedAccepted, plannedRemoteCandidates, plannedSalaryChecks, attempted, stopReason } = state.detailStats;
    return {
      detailTargetsPlannedSalaryChecks: plannedSalaryChecks,
      detailTargetsUnattempted: plannedAccepted + plannedRemoteCandidates + plannedSalaryChecks - attempted,
      detailStopReason: stopReason
    };
  }

  function buildStatistics(finalJobs, candidates) {
    const averageMinSalaryK = finalJobs.length
      ? Math.round(finalJobs.reduce((sum, job) => sum + Number(job.salaryMinK || 0), 0) / finalJobs.length * 100) / 100
      : null;
    const uniqueDetailCohort = uniqueJobsByUrl(candidates.filter(job => job.detailSucceeded));
    return {
      totals: {
        finalJobs: finalJobs.length,
        cityJobs: finalJobs.filter(job => job.searchCities?.length || (isCityJob(job) && !isRemoteJob(job))).length,
        selectedCityCount: state.config?.selectedCities?.length || 0,
        wuhan: finalJobs.filter(job => job.searchCities?.includes('武汉') || job.scope.split('/').includes('武汉')).length,
        remoteConfirmed: finalJobs.filter(job => job.remoteMatched).length,
        recruiterActivityKnown: finalJobs.filter(job => job.recruiterActivityStatus === 'known').length,
        recruiterActivityUnknown: finalJobs.filter(job => job.recruiterActivityStatus !== 'known').length,
        puaSalaryDecoded: candidates.filter(job => job.salaryFontMaps?.length && job.salaryMinK != null).length,
        detailTargetsPlannedAccepted: state.detailStats.plannedAccepted,
        detailTargetsPlannedRemoteCandidates: state.detailStats.plannedRemoteCandidates,
        detailTargetsDeferredAccepted: state.detailStats.deferredAccepted,
        ...detailCoverage(),
        detailEnriched: finalJobs.filter(job => job.detailSucceeded).length,
        fullJd: finalJobs.filter(job => job.descriptionQuality === 'full_jd').length,
        requirementReviewEligible: finalJobs.filter(job => job.requirementReviewEligible).length,
        detailCohortEnriched: uniqueDetailCohort.length,
        detailCohortFullJd: uniqueDetailCohort.filter(job => job.descriptionQuality === 'full_jd').length,
        detailCohortRequirementReviewEligible: uniqueDetailCohort.filter(job => job.requirementReviewEligible).length,
        averageMinSalaryK,
        totalCandidateHits: candidates.reduce((sum, job) => sum + Number(job.hitCount || 1), 0),
        duplicateCandidateHits: candidates.reduce((sum, job) => sum + Math.max(0, Number(job.hitCount || 1) - 1), 0),
        maxHitCount: candidates.reduce((max, job) => Math.max(max, Number(job.hitCount || 1)), 0)
      },
      byScope: countBy(finalJobs, job => job.scope.split('/')),
      bySearchCity: countBy(finalJobs, job => job.searchCities?.length ? job.searchCities : (job.cityName ? [job.cityName] : [])),
      bySearchProvince: countBy(finalJobs, job => job.searchProvinces || []),
      byCategory: countBy(finalJobs, job => job.categories),
      bySalaryBand: countBy(finalJobs, salaryBand),
      byArea: countBy(finalJobs, job => job.area),
      byCompany: countBy(finalJobs, job => job.company),
      byExperience: countBy(finalJobs, job => job.experience),
      byEducation: countBy(finalJobs, job => job.education),
      bySkill: countBy(finalJobs, job => job.skills),
      bySearchKeyword: countBy(finalJobs, job => job.searchKeywords),
      byRemoteStatus: countBy(finalJobs, job => job.remoteStatus),
      byRecruiterActivity: countBy(finalJobs, job => job.recruiterActive || '未知'),
      pageYield: state.pageStats
    };
  }

  function diagnosticSample(item) {
    return {
      scope: item.job.scope,
      scopeType: item.job.scopeType,
      cityName: item.job.cityName,
      provinceName: item.job.provinceName,
      cityCode: item.job.cityCode,
      searchCities: item.job.searchCities,
      title: item.job.title,
      salary: item.job.salary,
      salarySource: item.job.salarySource,
      salaryHadPua: item.job.salaryHadPua,
      parsedSalaryMinK: item.salary.minK,
      parsedSalaryMaxK: item.salary.maxK,
      area: item.job.area,
      company: item.job.company,
      relevanceScore: item.job.relevanceScore,
      categories: item.job.categories,
      remoteStatus: item.remote.status,
      remoteMatched: item.remote.matched,
      recruiterActive: item.job.recruiterActive,
      recruiterActivityStatus: item.job.recruiterActivityStatus,
      recruiterActivityMaxAgeDays: item.job.recruiterActivityMaxAgeDays,
      recruiterActivityMinAgeDays: item.job.recruiterActivityMinAgeDays,
      recruiterActivityUnverified: item.job.recruiterActivityUnverified,
      detailAttempted: item.job.detailAttempted,
      detailSucceeded: item.job.detailSucceeded,
      descriptionSource: item.job.descriptionSource,
      descriptionSelectorTrust: item.job.descriptionSelectorTrust,
      descriptionSanitized: item.job.descriptionSanitized,
      descriptionStartMarker: item.job.descriptionStartMarker,
      descriptionStopMarker: item.job.descriptionStopMarker,
      descriptionQuality: item.job.descriptionQuality,
      descriptionLength: item.job.descriptionLength,
      descriptionHash: item.job.descriptionHash,
      descriptionHasRoleEvidenceSignal: item.job.descriptionHasRoleEvidenceSignal,
      descriptionResponsibilitySignalCount: item.job.descriptionResponsibilitySignalCount,
      descriptionRequirementSignalCount: item.job.descriptionRequirementSignalCount,
      descriptionNoiseCount: item.job.descriptionNoiseCount,
      requirementReviewEligible: item.job.requirementReviewEligible,
      requirementReviewIneligibilityReasons: item.job.requirementReviewIneligibilityReasons,
      url: item.job.url,
      hitCount: item.job.hitCount,
      searchKeywords: item.job.searchKeywords,
      pages: item.job.pages,
      rawText: item.job.rawText,
      originalRawText: item.job.originalRawText
    };
  }

  function salaryDiagnostics(observations, candidates) {
    const maps = new Set(observations.flatMap(job => job.salaryFontMaps || []));
    return {
      digitMapBijectionOk: [...maps].every(salaryMapSignatureOk),
      salaryVerifiedFontMapCount: [...maps].filter(salaryMapSignatureOk).length,
      salaryDecodeFailedCount: candidates.filter(job => job.salaryDecodeFailed).length,
      salaryDecodeMismatchSamples: candidates.filter(job => job.salaryDecodeMismatch).slice(0, 10).map(job => ({
        title: job.title,
        pua: PUA_PATTERN.test(job.salaryOriginalText) ? job.salaryOriginalText : '',
        ...job.salaryDecodeMismatch
      }))
    };
  }

  function buildEvidenceCoverage(classified, finalJobs, config) {
    const salary = { atOrAboveThreshold: 0, belowThreshold: 0, negotiable: 0, daily: 0, hourly: 0, unknown: 0 };
    const remote = { confirmed: 0, notAttempted: 0, detailFailed: 0, checkedWithoutEvidence: 0, explicitlyUnsupported: 0 };
    for (const item of classified) {
      const type = item.salary.type;
      const comparable = ['monthlyK', 'annualWan'].includes(type) && item.salary.minK != null;
      salary[comparable ? (salaryPasses(item.salary, config) ? 'atOrAboveThreshold' : 'belowThreshold')
        : (['negotiable', 'daily', 'hourly'].includes(type) ? type : 'unknown')] += 1;
      if (!isRemoteJob(item.job)) continue;
      const job = item.job;
      remote[item.remote.matched ? 'confirmed'
        : item.remote.status === 'rejected' ? 'explicitlyUnsupported'
          : !job.detailAttempted ? 'notAttempted'
            : job.detailSucceeded ? 'checkedWithoutEvidence' : 'detailFailed'] += 1;
    }
    return {
      scopedCandidates: classified.length,
      distinctIdentifiedJobs: new Set(classified.map(item => currentBossJobUrl(item.job.url)).filter(Boolean)).size,
      retainedJobs: finalJobs.length,
      salary,
      remote
    };
  }

  function buildDiagnostics(rawJobs, uniqueJobs, classified, finalJobs, config, statistics) {
    const rejectedReasons = {};
    const samplesByReason = {};
    for (const item of classified) {
      if (!item.keep) rejectedReasons[item.reason] = (rejectedReasons[item.reason] || 0) + 1;
      if (!samplesByReason[item.reason]) samplesByReason[item.reason] = [];
      if (samplesByReason[item.reason].length < 20) samplesByReason[item.reason].push(diagnosticSample(item));
    }

    const salarySources = countBy(uniqueJobs.filter(job => job.salaryMinK != null), job => job.salarySource || 'unknown');
    const uniqueDetailCohort = uniqueJobsByUrl(uniqueJobs.filter(job => job.detailSucceeded));
    return {
      version: VERSION,
      generatedAt: new Date().toISOString(),
      config,
      searchUrlTemplate: SEARCH_URL_TEMPLATE,
      searchPageLimit: state.searchPageLimit,
      searchStopReason: state.searchStopReason,
      ...salaryDiagnostics([...rawJobs, ...uniqueJobs], uniqueJobs),
      counts: {
        rawCards: rawJobs.length,
        uniqueCardsBeforeFilter: uniqueJobs.length,
        candidatesWithoutCompany: uniqueJobs.filter(job => !job.company).length,
        keptWithoutCompany: finalJobs.filter(job => !job.company).length,
        duplicateRawHits: Math.max(0, rawJobs.length - uniqueJobs.length),
        totalMergedHits: uniqueJobs.reduce((sum, job) => sum + Number(job.hitCount || 1), 0),
        maxHitCount: uniqueJobs.reduce((max, job) => Math.max(max, Number(job.hitCount || 1)), 0),
        repeatedJobs: uniqueJobs.filter(job => Number(job.hitCount || 1) > 1).length,
        cardsWithPua: uniqueJobs.filter(job => job.salaryHadPua || PUA_PATTERN.test(job.originalRawText || '')).length,
        salaryParsed: classified.filter(item => item.salary.minK != null).length,
        salaryDecodedFromPua: classified.filter(item => item.salary.minK != null && item.job.salaryFontMaps.length).length,
        salaryPassed: classified.filter(item => item.salary.minK != null && salaryPasses(item.salary, config)).length,
        remoteConfirmed: finalJobs.filter(job => job.remoteMatched).length,
        candidateRemoteConfirmed: classified.filter(item => item.remote.matched).length,
        recruiterActivityKnownBeforeFinalFilter: uniqueJobs.filter(job => job.recruiterActivityStatus === 'known').length,
        recruiterActivityUnknown: classified.filter(item => item.job.recruiterActivityStatus !== 'known').length,
        recruiterActivityUnverifiedKept: finalJobs.filter(job => job.recruiterActivityUnverified).length,
        detailTargetsPlannedAccepted: state.detailStats.plannedAccepted,
        detailTargetsPlannedRemoteCandidates: state.detailStats.plannedRemoteCandidates,
        detailTargetsPlannedRecruiterActivityCandidates: 0,
        detailTargetsDeferredAccepted: state.detailStats.deferredAccepted,
        ...detailCoverage(),
        detailAttempted: state.detailStats.attempted,
        detailSucceeded: state.detailStats.succeeded,
        detailFailed: state.detailStats.failed,
        detailBlocked: state.detailStats.blocked,
        finalDetailEnriched: finalJobs.filter(job => job.detailSucceeded).length,
        fullJd: finalJobs.filter(job => job.descriptionQuality === 'full_jd').length,
        partialJd: finalJobs.filter(job => job.descriptionQuality === 'partial_jd').length,
        cardOnly: finalJobs.filter(job => job.descriptionQuality === 'card_only').length,
        unavailableJd: finalJobs.filter(job => job.descriptionQuality === 'unavailable').length,
        requirementReviewEligible: finalJobs.filter(job => job.requirementReviewEligible).length,
        requirementReviewBlocked: finalJobs.filter(job => !job.requirementReviewEligible).length,
        detailCohortFullJd: uniqueDetailCohort.filter(job => job.descriptionQuality === 'full_jd').length,
        detailCohortPartialJd: uniqueDetailCohort.filter(job => job.descriptionQuality === 'partial_jd').length,
        detailCohortRequirementReviewEligible: uniqueDetailCohort.filter(job => job.requirementReviewEligible).length,
        finalKeptBeforeCrossScopeDedupe: classified.filter(item => item.keep).length,
        finalAfterCrossScopeDedupe: finalJobs.length
      },
      salarySources,
      rejectedReasons,
      samplesByReason,
      pageStats: state.pageStats,
      ...buildSearchCoverage(state.pageStats, classified),
      evidenceCoverage: buildEvidenceCoverage(classified, finalJobs, config),
      statistics
    };
  }

  function csvCell(value) {
    const normalized = Array.isArray(value) ? value.join(' | ') : value;
    return `"${String(normalized ?? '').replaceAll('"', '""')}"`;
  }

  function toCsv(jobs) {
    const columns = [
      ['scope', '范围'],
      ['scopeTypes', '搜索类型'],
      ['searchCities', '搜索城市'],
      ['searchProvinces', '搜索省份'],
      ['searchCityCodes', '城市编码'],
      ['searchKeyword', '命中搜索词'],
      ['hitCount', '重复命中次数'],
      ['firstSeenAt', '首次命中时间'],
      ['lastSeenAt', '最后命中时间'],
      ['title', '岗位名称'],
      ['categories', '岗位分类'],
      ['relevanceScore', '相关度分数'],
      ['salary', '薪资原文/解码后'],
      ['salarySource', '薪资来源'],
      ['salaryHadPua', '薪资是否字体混淆'],
      ['salaryMinK', '月薪下限K'],
      ['salaryMaxK', '月薪上限K'],
      ['salaryMonths', '薪数'],
      ['annualMinWan', '估算年薪下限万'],
      ['annualMaxWan', '估算年薪上限万'],
      ['area', '地点'],
      ['remoteStatus', '远程状态'],
      ['remoteConfidence', '远程置信度'],
      ['remoteEvidence', '远程证据字段'],
      ['company', '公司'],
      ['experience', '经验'],
      ['education', '学历'],
      ['skills', '技能标签'],
      ['tags', '卡片标签'],
      ['publishedAt', '发布时间'],
      ['recruiterActive', '招聘者活跃'],
      ['recruiterActivityStatus', '招聘者活跃解析状态'],
      ['recruiterActivityMaxAgeDays', '招聘者活跃最大估算天数'],
      ['recruiterActivityMinAgeDays', '招聘者活跃最小估算天数'],
      ['detailSucceeded', '详情页读取成功'],
      ['descriptionSource', 'JD来源'],
      ['descriptionSelectorTrust', 'JD选择器可信级别'],
      ['descriptionSanitized', 'JD是否完成页面裁剪'],
      ['descriptionStartMarker', 'JD起始标记'],
      ['descriptionStopMarker', 'JD截止标记'],
      ['descriptionQuality', 'JD质量'],
      ['descriptionLength', 'JD长度'],
      ['descriptionHash', 'JD指纹'],
      ['descriptionHasRoleEvidenceSignal', 'JD包含岗位证据'],
      ['descriptionResponsibilitySignalCount', '职责证据计数'],
      ['descriptionRequirementSignalCount', '要求证据计数'],
      ['descriptionNoiseCount', 'JD页面噪声计数'],
      ['requirementReviewEligible', '可用于Requirement验收'],
      ['requirementReviewIneligibilityReasons', 'Requirement验收阻断原因'],
      ['url', '职位链接'],
      ['pages', '搜索页码'],
      ['collectedAt', '采集时间'],
      ['rawText', '卡片原文'],
      ['description', '职位描述摘要'],
      ['recruiterActivityUnverified', '招聘者活跃未核实']
    ];
    const lines = [columns.map(([, label]) => csvCell(label)).join(',')];
    for (const job of jobs) lines.push(columns.map(([key]) => csvCell(job[key])).join(','));
    return `\uFEFF${lines.join('\n')}`;
  }

  function buildRequirementReviewDataset(finalJobs, config, statistics) {
    const requiredSampleSize = REQUIREMENT_REVIEW_SAMPLE_SIZE;
    const similarityThreshold = 0.82;
    const eligibleJobs = finalJobs.filter(job => job.requirementReviewEligible && clean(job.company));
    const { distinctJobs, excludedNearDuplicates } = selectDistinctRequirementReviewJobs(
      eligibleJobs,
      similarityThreshold
    );
    const selectedJobs = distinctJobs.slice(0, requiredSampleSize);
    const ready = selectedJobs.length === requiredSampleSize;
    const qualityGate = {
      requiredSampleSize,
      eligibleCount: eligibleJobs.length,
      distinctEligibleCount: distinctJobs.length,
      nearDuplicateCount: excludedNearDuplicates.length,
      selectedCount: selectedJobs.length,
      status: ready ? 'ready' : 'blocked',
      blockers: ready ? [] : ['insufficient_distinct_full_jd_jobs']
    };
    return {
      version: VERSION,
      generatedAt: new Date().toISOString(),
      purpose: 'requirement_manual_quality_review',
      qualityGate,
      selectionPolicy: {
        descriptionSimilarity: 'nfkc_alphanumeric_5gram_jaccard',
        nearDuplicateThreshold: similarityThreshold
      },
      excludedNearDuplicates,
      config,
      statistics: {
        ...statistics,
        requirementReviewDataset: qualityGate
      },
      jobs: selectedJobs,
      candidates: []
    };
  }

  async function dataDownload(filename, mime, content, saveAs = false) {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    try {
      return await chrome.downloads.download({ url, filename, saveAs });
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
  }

  function waitForTabComplete(tabId, url) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        chrome.tabs.onUpdated.removeListener(listener);
        reject(Object.assign(new Error('页面加载超时'), { code: 'navigation_timeout' }));
      }, 70_000);
      const listener = (updatedId, changeInfo) => {
        if (updatedId === tabId && changeInfo.status === 'complete') {
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
      chrome.tabs.update(tabId, { url, active: true }).catch(error => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        reject(error);
      });
    });
  }

  async function sendToJobTab(message, retries = 8) {
    let lastError;
    for (let i = 0; i < retries; i += 1) {
      try {
        return await chrome.tabs.sendMessage(state.jobTabId, message);
      } catch (error) {
        lastError = error;
        await delay(750);
      }
    }
    throw lastError || new Error('无法连接到 BOSS 页面');
  }

  async function waitForVerification(meta, type = 'SCRAPE_PAGE') {
    log('需要人工登录或完成安全验证。请在 BOSS 标签页处理，插件不会尝试绕过。');
    let finished = false;
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error('等待人工验证超时'), { code: 'verification_timeout' }));
      }, 600_000);
    });
    const poll = async () => {
      await chrome.tabs.update(state.jobTabId, { active: true }).catch(() => {});
      while (!finished && !state.aborted) {
        await delay(5_000);
        if (finished || state.aborted) break;
        const result = await sendToJobTab({ type, meta }, 1).catch(() => null);
        if (finished || state.aborted) break;
        if (!result || result.blocked || result.error) continue;
        const ready = type === 'SCRAPE_DETAIL'
          ? Boolean(result.collectedAt)
          : ['read', 'no_results'].includes(result.pageState)
            && (result.observedPage == null || result.observedPage === meta.page);
        if (ready) {
          log('页面已可读取，继续运行。');
          return result;
        }
      }
      throw new Error('用户已停止任务');
    };
    try {
      return await Promise.race([poll(), deadline]);
    } finally {
      finished = true;
      clearTimeout(timer);
    }
  }

  function recordSearchPage(result, meta, history, scopeSeen) {
    const observedPage = result?.observedPage ?? null;
    const row = {
      status: 'unready', issue: result?.issue || 'no_readable_cards', observedPage,
      layout: ['job_list_box', 'rec_job_list'].includes(result?.layout) ? result.layout : null,
      jobs: [], cards: 0, newWithinQuery: 0, newWithinScope: 0, newJobUrlsWithinQuery: [],
      sameAsPreviousPage: false, noNewReads: 0
    };
    if (result?.blocked) {
      row.status = 'blocked';
      row.issue = '';
    } else if (result?.error) {
      row.status = 'read_failed';
      row.issue = ['navigation_timeout', 'navigation_failed', 'message_failed', 'content_read_failed']
        .includes(result.issue) ? result.issue : 'page_read_failed';
    } else if (observedPage !== null && observedPage !== meta.page) {
      row.issue = 'visible_page_mismatch';
    } else if (result?.pageState === 'no_results') {
      row.status = 'no_results';
      row.issue = '';
    } else if (result?.pageState === 'read') {
      const urls = new Set();
      for (const job of result.jobs || []) {
        const url = currentBossJobUrl(job.url);
        if (!url || urls.has(url)) continue;
        urls.add(url);
        row.jobs.push({ ...job, url });
        if (!history.seen.has(url)) row.newJobUrlsWithinQuery.push(url);
        if (!scopeSeen.has(url)) row.newWithinScope += 1;
        history.seen.add(url);
        scopeSeen.add(url);
      }
      if (urls.size) {
        row.cards = urls.size;
        row.newWithinQuery = row.newJobUrlsWithinQuery.length;
        row.sameAsPreviousPage = history.previous?.size === urls.size
          && [...urls].every(url => history.previous.has(url));
        row.status = result.lastPage ? 'last_page' : row.sameAsPreviousPage ? 'repeated' : 'read';
        row.issue = row.layout === 'rec_job_list' && meta.page > 1 && observedPage === null && row.newWithinQuery === 0
          ? 'pagination_unverified' : '';
        history.previous = urls;
        history.noNewReads = row.newWithinQuery === 0 ? history.noNewReads + 1 : 0;
        row.noNewReads = history.noNewReads;
        return row;
      }
    }
    history.previous = null;
    history.noNewReads = 0;
    return row;
  }

  function buildSearchCoverage(pageStats, classified) {
    const scopes = new Map();
    const allFirstLinks = new Set();
    const allFollowupLinks = new Set();
    const countOutside = (followup, first) => [...followup].filter(url => !first.has(url)).length;
    for (const {
      scope, scopeType, page, status, observedPage, cards, newWithinScope, newWithinQuery,
      newJobUrlsWithinQuery = [], skippedAfterUnreadFirstPage = 0
    } of pageStats) {
      if (!scopes.has(scope)) scopes.set(scope, {
        scope, scopeType, requestedPages: 0, readPages: 0, cardPages: 0, rawHits: 0,
        uniqueCards: 0, kept: 0, skippedAfterUnreadFirstPage: 0, pageStatuses: {}, rejectedReasons: {},
        firstLinks: new Set(), followupLinks: new Set(),
        followup: { requestedPages: 0, pagesWithNewLinks: 0, pagesWithoutNewLinks: 0,
          pagesWithUnverifiedNumber: 0, unreadPages: 0, explicitEmptyPages: 0 }
      });
      const row = scopes.get(scope);
      row.requestedPages += 1;
      if (['read', 'repeated', 'last_page', 'no_results'].includes(status)) row.readPages += 1;
      if (cards > 0) row.cardPages += 1;
      row.rawHits += cards;
      row.uniqueCards += newWithinScope;
      row.skippedAfterUnreadFirstPage += skippedAfterUnreadFirstPage;
      row.pageStatuses[status] = (row.pageStatuses[status] || 0) + 1;
      const followup = page > 1;
      if (followup) {
        row.followup.requestedPages += 1;
        if (status === 'no_results') row.followup.explicitEmptyPages += 1;
        else if (unreadSearchPage({ status }) || status === 'blocked') row.followup.unreadPages += 1;
        else if (cards > 0) {
          if (newWithinQuery > 0) row.followup.pagesWithNewLinks += 1;
          else row.followup.pagesWithoutNewLinks += 1;
          if (observedPage == null) row.followup.pagesWithUnverifiedNumber += 1;
        }
      }
      if (page >= 1 && cards > 0 && ['read', 'repeated', 'last_page'].includes(status)) {
        const scopedLinks = followup ? row.followupLinks : row.firstLinks;
        const allLinks = followup ? allFollowupLinks : allFirstLinks;
        for (const link of newJobUrlsWithinQuery) {
          const url = currentBossJobUrl(link);
          if (!url) continue;
          scopedLinks.add(url);
          allLinks.add(url);
        }
      }
    }
    for (const item of classified) {
      const row = scopes.get(item.job.scope);
      if (!row) continue;
      if (item.keep) row.kept += 1;
      else row.rejectedReasons[item.reason] = (row.rejectedReasons[item.reason] || 0) + 1;
    }
    return {
      searchCoverage: Array.from(scopes.values(), ({ firstLinks, followupLinks, followup, ...row }) => ({
        ...row, followup: { ...followup, newLinksAfterFirstPage: countOutside(followupLinks, firstLinks) }
      })),
      searchNewLinksAfterFirstPage: countOutside(allFollowupLinks, allFirstLinks)
    };
  }

  const PAGE_STATUS_LABELS = {
    read: '已读', repeated: '链接集合与上一页相同', last_page: '已读（站点标记末页）',
    no_results: '站点明确无结果', unready: '页面未就绪或无法确认', read_failed: '读取失败',
    blocked: '等待人工登录或验证'
  };
  const PAGE_ISSUE_LABELS = {
    document_loading: '页面仍在加载',
    main_list_unavailable: '未显示主岗位列表',
    search_shell_without_results: '搜索栏已显示，但没有主列表或岗位链接',
    main_list_unrecognized: '页面有岗位链接，但无法确认哪些属于主列表',
    main_list_ambiguous: '检测到多个主列表，不能安全读取',
    no_readable_cards: '未读到可用卡片，也没有明确无结果提示',
    search_context_mismatch: '标签页的关键词、城市或页码与请求不符',
    visible_query_mismatch: '可见搜索词与请求不符或尚未显示',
    visible_page_mismatch: '界面页码与请求不符',
    page_read_failed: '没有收到可用的页面读取结果',
    navigation_timeout: '搜索页导航超时',
    navigation_failed: '无法打开搜索页',
    message_failed: '无法与搜索页中的扩展脚本通信',
    content_read_failed: '扩展读取搜索页时出错',
    pagination_unverified: '未读到新链接，不能确认翻页'
  };
  const unreadSearchPage = ({ status }) => status === 'unready' || status === 'read_failed';

  async function collectSearchPages(config) {
    const tasks = buildTasks(config);
    const pagesPerQuery = Number(config.pagesPerQuery || 1);
    const total = tasks.length * pagesPerQuery;
    state.searchPageLimit = total;
    el('progress').max = total;
    el('summary').textContent = `共 ${tasks.length} 组搜索，最多加载 ${total} 页。`;
    log(`v${VERSION}：启用稳定去重合并、BOSS 私有字体薪资解码、字段来源诊断和详情补采。`);

    const tab = await chrome.tabs.create({ url: 'https://www.zhipin.com/', active: true });
    state.jobTabId = tab.id;
    let completed = 0;
    let consecutiveUnread = 0;

    const seenByScope = new Map();
    for (const task of tasks) {
      if (!seenByScope.has(task.scope)) seenByScope.set(task.scope, new Set());
      const taskHistory = { seen: new Set(), previous: null, noNewReads: 0 };
      for (let pageNo = 1; pageNo <= pagesPerQuery; pageNo += 1) {
        if (state.aborted) throw new Error('用户已停止任务');
        const url = makeUrl(task, pageNo);
        const meta = {
          scope: task.scope,
          scopeType: task.scopeType,
          cityName: task.cityName,
          provinceName: task.provinceName,
          cityOrder: task.cityOrder,
          searchKeyword: task.keyword,
          searchQuery: task.query,
          searchUrl: url,
          cityCode: task.city,
          page: pageNo
        };

        log(`${task.scope} · ${task.keyword} · 第 ${pageNo} 页`);
        const startedAt = Date.now();
        let result;
        let interruption;
        let failureStage = 'navigation_failed';
        try {
          await waitForTabComplete(state.jobTabId, url);
          await delay(1_300);
          if (state.aborted) throw new Error('用户已停止任务');
          failureStage = 'message_failed';
          result = await sendToJobTab({ type: 'SCRAPE_PAGE', meta });
          if (result?.blocked) result = await waitForVerification(meta, 'SCRAPE_PAGE');
        } catch (error) {
          if (state.aborted || result?.blocked) interruption = error;
          else result = { error: true, issue: error?.code === 'navigation_timeout' ? error.code : failureStage };
        }
        const { jobs, noNewReads, ...outcome } = recordSearchPage(
          result, meta, taskHistory, seenByScope.get(task.scope)
        );
        // A matching search shell without a readable list is not a confirmed zero.
        // Skip only this search's follow-up pages so one keyword cannot trip the batch cutoff by itself.
        const skippedAfterUnreadFirstPage = pageNo === 1 && outcome.status === 'unready'
          && outcome.issue === 'search_shell_without_results' ? pagesPerQuery - 1 : 0;
        state.jobs.push(...jobs);
        const extraction = jobs.length ? result?.extraction || {} : {};
        state.pageStats.push({
          scope: task.scope,
          scopeType: task.scopeType,
          cityName: task.cityName,
          provinceName: task.provinceName,
          cityCode: task.city,
          keyword: task.keyword,
          query: task.query,
          page: pageNo,
          ...outcome,
          ...(skippedAfterUnreadFirstPage ? { skippedAfterUnreadFirstPage } : {}),
          puaCards: extraction.puaCards || 0,
          decodedCharacters: extraction.decodedCharacters || 0,
          durationMs: Date.now() - startedAt,
          salarySamples: jobs.length ? result?.salarySamples || [] : []
        });

        const explanation = PAGE_ISSUE_LABELS[outcome.issue];
        log(`${PAGE_STATUS_LABELS[outcome.status]}${explanation ? `（${explanation}）` : ''}：请求第 ${pageNo} 页，界面页码 ${outcome.observedPage ?? '未确认'}，版式 ${outcome.layout ?? '未识别'}；${jobs.length} 条，该词新增 ${outcome.newWithinQuery} 条、该范围新增 ${outcome.newWithinScope} 条。`);
        if (jobs.length) log(`本页薪资样例：${(result?.salarySamples || []).join(' / ') || '无'}`);

        completed += 1;
        el('progress').value = completed;
        el('summary').textContent = `搜索进度 ${completed}/${total}，累计原始 ${state.jobs.length} 条。`;

        if (interruption) throw interruption;
        consecutiveUnread = unreadSearchPage(outcome) ? consecutiveUnread + 1 : 0;
        if (consecutiveUnread >= MAX_CONSECUTIVE_UNREAD_PAGES && completed < total) {
          state.searchStopReason = 'consecutive_unread_pages';
          log(`连续 ${consecutiveUnread} 个搜索页无法读取，停止打开新页面。已尝试 ${completed} 页，计划最多 ${total} 页；这不代表站点没有岗位。`);
          return;
        }
        if (outcome.status === 'last_page' || outcome.status === 'no_results') break;
        if (config.smartStop && noNewReads >= 2 && pageNo < pagesPerQuery) {
          log('连续两次成功读到列表但该词没有新增链接，提前停止；这不代表已确认站点末页。');
          break;
        }
        if (skippedAfterUnreadFirstPage) {
          log(`本组首页未能确认，后续 ${skippedAfterUnreadFirstPage} 页不再尝试；继续下一组。未判定为零岗位。`);
        }
        await delay(randomDelay(config));
        if (skippedAfterUnreadFirstPage) break;
      }
    }
  }

  function detailPriority(job, initialClass) {
    let score = Number(job.relevanceScore || 0);
    if (isRemoteJob(job) && initialClass.pendingDetail) {
      // “关键词 + 远程”搜出来的卡片若还标着线下城市，先让地点本身就是全国/远程的候选进额度。
      score += initialClass.reason === '待详情页确认远程（卡片为线下城市）' ? 300 : 1000;
    }
    if (job.remoteMatched) score += 100;
    score += Number(job.salaryMinK || 0);
    return score;
  }

  function normalizeCardIdentityPart(value = '') {
    return String(value ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  function detailCardIdentity(job = {}) {
    const parts = [job.title, job.company, job.area, job.salary]
      .map(normalizeCardIdentityPart);
    return parts.some(Boolean) ? parts.join('|') : '';
  }

  function prioritizeAcceptedTargetsForReview(targets) {
    const primary = [];
    const deferredDuplicates = [];
    const seen = new Set();
    for (const target of targets) {
      const identity = detailCardIdentity(target.job);
      if (identity && seen.has(identity)) {
        deferredDuplicates.push(target);
        continue;
      }
      if (identity) seen.add(identity);
      primary.push(target);
    }
    return [...primary, ...deferredDuplicates];
  }

  function selectDetailTargets(uniqueTargets, detailMode, limit) {
    const pendingRemote = uniqueTargets.filter(target => target.initialClass.pendingDetail && isRemoteJob(target.job));
    if (detailMode === 'off' || !limit) return [];
    if (detailMode === 'remote') return pendingRemote.slice(0, limit);
    const accepted = prioritizeAcceptedTargetsForReview(uniqueTargets.filter(target => target.initialClass.keep));
    const remoteReserve = limit >= 2
      ? Math.min(REMOTE_DETAIL_QUOTA, pendingRemote.length, Math.max(1, Math.floor(limit / 4)))
      : 0;
    const picked = accepted.slice(0, limit - remoteReserve);
    const prioritized = [...picked, ...pendingRemote.slice(0, limit - picked.length)];
    return [...prioritized, ...uniqueTargets.filter(target => target.salaryCheck).slice(0, limit - prioritized.length)];
  }

  function planDetailTargets(uniqueJobs, config) {
    const limit = Math.max(0, Math.floor(Number(config.detailLimit ?? 40)));
    if (config.detailMode === 'off' || !limit) return { targets: [], deferredAccepted: 0 };
    const byUrl = new Map();
    for (const rawJob of uniqueJobs) {
      const initialClass = classify(rawJob, config, 'initial');
      const job = initialClass.job;
      if (!job.url) continue;
      const salaryCheckClass = config.detailMode === 'matched' && job.salaryDecodeFailed && !job.salaryDecodeConflict
        ? classify(job, config, 'salary-detail') : null;
      const salaryCheck = Boolean(salaryCheckClass?.keep || salaryCheckClass?.pendingDetail);
      const bucket = initialClass.keep && config.detailMode === 'matched' ? 3 : initialClass.pendingDetail ? 2 : salaryCheck ? 1 : 0;
      if (!bucket) continue;
      const priority = detailPriority(job, salaryCheck ? salaryCheckClass : initialClass);
      const previous = byUrl.get(job.url);
      if (!previous || bucket > previous.bucket || (bucket === previous.bucket && priority > previous.priority)) {
        byUrl.set(job.url, { job, initialClass, priority, bucket, salaryCheck });
      }
    }
    const uniqueTargets = [...byUrl.values()].sort((a, b) => b.priority - a.priority);
    const targets = selectDetailTargets(uniqueTargets, config.detailMode, limit);
    return {
      targets,
      deferredAccepted: uniqueTargets.filter(item => item.initialClass.keep).length
        - targets.filter(item => item.initialClass.keep).length
    };
  }

  async function enrichDetails(uniqueJobs, config) {
    if (config.detailMode === 'off') return uniqueJobs;
    const { targets, deferredAccepted } = planDetailTargets(uniqueJobs, config);
    state.detailStats.plannedAccepted = targets.filter(target => target.initialClass.keep).length;
    state.detailStats.plannedRemoteCandidates = targets.filter(target => target.initialClass.pendingDetail).length;
    state.detailStats.plannedSalaryChecks = targets.filter(target => target.salaryCheck).length;
    state.detailStats.deferredAccepted = deferredAccepted;

    if (!targets.length) {
      log('没有需要补采详情的岗位。');
      return uniqueJobs;
    }
    if (state.searchStopReason) {
      state.detailStats.stopReason = 'search_interrupted';
      log(`多页连续无法读取，未打开任何详情页；${targets.length} 条已选详情待补采，保留已读取的卡片。`);
      return uniqueJobs;
    }

    log(`开始详情补采：${targets.length} 条。已通过岗位 ${state.detailStats.plannedAccepted} 条，全国远程候选 ${state.detailStats.plannedRemoteCandidates} 条，薪资待核实 ${state.detailStats.plannedSalaryChecks} 条。活跃度未核实不单独占用额度。`);
    const detailsByUrl = new Map();
    let index = 0;
    for (const { job } of targets) {
      if (state.aborted) throw new Error('用户已停止任务');
      index += 1;
      state.detailStats.attempted += 1;
      el('summary').textContent = `详情补采 ${index}/${targets.length}：${job.title}`;
      try {
        await waitForTabComplete(state.jobTabId, job.url);
        await delay(1_100);
        const meta = { url: job.url, title: job.title, scope: job.scope };
        let detail = await sendToJobTab({ type: 'SCRAPE_DETAIL', meta });
        if (detail?.blocked) {
          state.detailStats.blocked += 1;
          detail = await waitForVerification(meta, 'SCRAPE_DETAIL');
        }
        if (!detail?.collectedAt || detail.error) throw new Error(detail?.error || '未读到岗位详情');
        if (detail.url && detail.url !== job.url) throw new Error('详情链接与列表岗位不一致');
        detailsByUrl.set(job.url, {
          detailAttempted: true,
          detailSucceeded: true,
          company: detail.url === job.url ? detail.company || '' : '',
          ...(detail.url === job.url ? salaryFields(detail) : {}),
          description: detail.description || '',
          descriptionSource: detail.descriptionSource || '',
          descriptionSelectorTrust: detail.descriptionSelectorTrust || '',
          descriptionSanitized: Boolean(detail.descriptionSanitized),
          descriptionStartMarker: detail.descriptionStartMarker || '',
          descriptionStopMarker: detail.descriptionStopMarker || '',
          requirementReviewIneligibilityReasons: detail.requirementReviewIneligibilityReasons || [],
          detailCollectedAt: detail.collectedAt || new Date().toISOString(),
          publishedAt: detail.publishedAt || '',
          recruiterActive: detail.recruiterActive || '',
          skills: detail.skills || []
        });
        state.detailStats.succeeded += 1;
        const remote = detectRemote(detail);
        const quality = assessDescriptionQuality({
          description: detail.description,
          descriptionSource: detail.descriptionSource,
          descriptionSelectorTrust: detail.descriptionSelectorTrust,
          descriptionSanitized: detail.descriptionSanitized,
          detailAttempted: true,
          detailSucceeded: true
        });
        log(`详情 ${index}/${targets.length}：${job.title}；远程=${remote.status}；JD=${quality.descriptionQuality}(${quality.descriptionLength})；技能=${(detail.skills || []).join('/') || '未识别'}`);
      } catch (error) {
        state.detailStats.failed += 1;
        detailsByUrl.set(job.url, {
          detailAttempted: true,
          detailSucceeded: false,
          detailError: String(error?.message || error)
        });
        log(`详情补采失败：${job.title} · ${error?.message || error}`);
        if (state.aborted) throw new Error('用户已停止任务');
        if (error?.code === 'verification_timeout') {
          state.detailStats.stopReason = error.code;
          log(`人工验证超时，停止打开新详情，保留已有结果；${detailCoverage().detailTargetsUnattempted} 条计划内详情未尝试。`);
          break;
        }
      }
      await delay(randomDelay(config, 0.65));
    }

    return uniqueJobs.map(job => {
      const detail = detailsByUrl.get(job.url);
      return detail ? normalizeJob({
        ...job, ...detail, ...mergeSalary(job, detail), company: job.company || detail.company, recruiterActive: detail.recruiterActive || job.recruiterActive
      }) : job;
    });
  }

  function sortFinalJobs(jobs, config = {}) {
    const orderByCode = new Map((config.selectedCities || []).map((city, index) => [String(city.code), index]));
    const cityRank = job => {
      const codes = job.searchCityCodes || (job.cityCode ? [job.cityCode] : []);
      const ranks = codes.map(code => orderByCode.get(String(code))).filter(Number.isFinite);
      return ranks.length ? Math.min(...ranks) : 9998;
    };
    return [...jobs].sort((a, b) => {
      const scopeA = a.searchCities?.length ? 0 : (isRemoteJob(a) ? 1 : 2);
      const scopeB = b.searchCities?.length ? 0 : (isRemoteJob(b) ? 1 : 2);
      return scopeA - scopeB
        || cityRank(a) - cityRank(b)
        || Number(b.relevanceScore || 0) - Number(a.relevanceScore || 0)
        || Number(b.salaryMinK || 0) - Number(a.salaryMinK || 0)
        || String(a.company).localeCompare(String(b.company), 'zh-CN');
    });
  }

  function renderDiagnostics(diagnostics) {
    const c = diagnostics.counts;
    log(`过滤诊断：原始 ${c.rawCards}，按范围去重 ${c.uniqueCardsBeforeFilter}，薪资可解析 ${c.salaryParsed}，其中字体解码 ${c.salaryDecodedFromPua}，最终 ${c.finalAfterCrossScopeDedupe}。`);
    log(`薪资未核实 ${diagnostics.salaryDecodeFailedCount} 条，未参与筛选；验证通过的字体映射 ${diagnostics.salaryVerifiedFontMapCount} 套。`);
    const { distinctIdentifiedJobs, salary, remote } = diagnostics.evidenceCoverage;
    log(`按职位链接跨范围去重：${distinctIdentifiedJobs} 个候选。薪资低于门槛 ${salary.belowThreshold}，面议 ${salary.negotiable}，按天/次 ${salary.daily}，按小时 ${salary.hourly}，未知 ${salary.unknown}（按范围候选计）。`);
    log(`远程范围候选：已确认 ${remote.confirmed}，未补采 ${remote.notAttempted}，详情失败 ${remote.detailFailed}，已查但无证据 ${remote.checkedWithoutEvidence}，明确不支持 ${remote.explicitlyUnsupported}。`);
    log(`详情补采：尝试 ${c.detailAttempted}，页面读取成功 ${c.detailSucceeded}，失败 ${c.detailFailed}；完整 JD ${c.fullJd}，可用于 Requirement 验收 ${c.requirementReviewEligible}。`);
    log(`招聘者活跃：卡片/详情已知 ${c.recruiterActivityKnownBeforeFinalFilter}，未知 ${c.recruiterActivityUnknown}；保留时仍未核实 ${c.recruiterActivityUnverifiedKept} 条（包括跨窗口标签）。`);
    for (const row of diagnostics.searchCoverage) {
      const statuses = Object.entries(row.pageStatuses)
        .map(([status, count]) => `${PAGE_STATUS_LABELS[status]} ${count}`).join('；');
      const mainReasons = Object.entries(row.rejectedReasons).sort((a, b) => b[1] - a[1]).slice(0, 3)
        .map(([reason, count]) => `${reason} ${count}`).join('；');
      log(`${row.scope}：请求 ${row.requestedPages} 页，已读取 ${row.readPages} 页（${statuses}），其中 ${row.cardPages} 页读到卡片；命中 ${row.rawHits} 次，去重候选 ${row.uniqueCards} 条，保留 ${row.kept} 条（跨范围去重前）。${mainReasons ? `主要排除：${mainReasons}。` : ''}`);
      const f = row.followup;
      if (f.requestedPages) log(`${row.scope}后续页：请求 ${f.requestedPages} 页；读到卡片且该词有新增 ${f.pagesWithNewLinks} 页、无新增 ${f.pagesWithoutNewLinks} 页，其中页码未核实 ${f.pagesWithUnverifiedNumber} 页；未读到 ${f.unreadPages} 页、站点明确无结果 ${f.explicitEmptyPages} 页。相对本范围所有首页新增 ${f.newLinksAfterFirstPage} 个不同链接。`);
      if (row.skippedAfterUnreadFirstPage) log(`${row.scope}：因首页无法确认，未尝试该组的 ${row.skippedAfterUnreadFirstPage} 个后续页。`);
    }
    if (diagnostics.searchCoverage.some(row => row.followup.requestedPages)) {
      log(`相对所有搜索的首页，后续页跨范围去重后新增 ${diagnostics.searchNewLinksAfterFirstPage} 个链接。链接新增不等于页码已核实。`);
    }
    const reasons = Object.entries(diagnostics.rejectedReasons).map(([reason, count]) => `${reason} ${count}`).join('；');
    if (reasons) log(`过滤原因：${reasons}`);
  }

  function logZeroResultHint(diagnostics) {
    const reasons = Object.entries(diagnostics.rejectedReasons).sort((a, b) => b[1] - a[1]);
    const dominant = reasons[0];
    log(`本轮最终 0 条。占位最多的过滤原因：${dominant ? `${dominant[0]} ${dominant[1]} 条` : '无'}。`);
    if (dominant) {
      const hints = {
        薪资低于阈值: '可下调“月薪下限”或用“上限达标”薪资模式。',
        '薪资无法解析': '未核实薪资、面议和按天结算的岗位不参与月薪比较；可查看诊断或在详情页核对。',
        '岗位相关度低于阈值': '可下调“岗位与搜索词最低匹配分”，或换更贴近岗位名的搜索词。',
        '招聘者超过': '可把“招聘者最近多久活跃”改成不限制，扩大召回。',
        '未识别远程标记': '“全国远程”是用“关键词 + 远程”搜的，命中要求卡片或详情里出现远程证据；不需要远程可以关掉它。',
        待详情页确认远程: '纯远程候选可用单独的补采模式；混合模式最多优先预留 10 个名额。'
      };
      const hint = Object.entries(hints).find(([prefix]) => dominant[0].startsWith(prefix));
      if (hint) log(`建议：${hint[1]}`);
    }
  }

  async function run() {
    const { pendingConfig } = await chrome.storage.local.get('pendingConfig');
    if (!pendingConfig) throw new Error('没有读取到配置，请从插件弹窗重新开始。');
    state.config = normalizeRuntimeConfig({ ...pendingConfig, version: VERSION });

    await collectSearchPages(state.config);
    const uniqueScopedBeforeDetail = dedupe(state.jobs, true);
    const enriched = await enrichDetails(uniqueScopedBeforeDetail, state.config);
    // All sightings of the same job share verified pay evidence before final
    // classification; otherwise one scope could hide a disagreement in another.
    const uniqueScopedJobs = reconcileJobSalaries(enriched);
    const classified = uniqueScopedJobs.map(job => classify(job, state.config, 'final'));
    const keptBeforeDedupe = classified.filter(item => item.keep).map(item => normalizeJob({
      ...item.job,
      decision: item.reason,
      remoteMatched: item.remote.matched,
      remoteStatus: item.remote.status,
      remoteConfidence: item.remote.confidence,
      remoteEvidence: item.remote.evidence
    }));
    const finalJobs = sortFinalJobs(dedupe(keptBeforeDedupe, false), state.config).map(job => ({
      ...job,
      recruiterActivityUnverified: activityUnverified(
        recruiterActivityWithin(job.recruiterActive, state.config.recruiterActivityMaxDays)
      )
    }));
    const statistics = buildStatistics(finalJobs, uniqueScopedJobs);
    const diagnostics = buildDiagnostics(state.jobs, uniqueScopedJobs, classified, finalJobs, state.config, statistics);
    renderDiagnostics(diagnostics);
    const hasUnread = state.pageStats.some(unreadSearchPage);
    const paginationUnverified = state.pageStats.some(row => row.issue === 'pagination_unverified');
    const followupNumberUnverified = diagnostics.searchCoverage.some(row => row.followup.pagesWithUnverifiedNumber);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const diagnosticJson = JSON.stringify(diagnostics, null, 2);
    const diagnosticFilename = `boss-job-filter-diagnostics-v${VERSION}-${stamp}.json`;
    state.latestDiagnostic = { filename: diagnosticFilename, json: diagnosticJson };
    el('diagnostics').disabled = false;
    if (!state.jobs.length && hasUnread) {
      const message = '采集失败：没有读到岗位卡片，且存在无法确认的搜索页。只导出诊断，不覆盖上次结果。';
      el('summary').textContent = message;
      document.title = '采集失败：未读到岗位列表';
      log(message);
      log('请在 BOSS 标签页确认是否显示主岗位列表；需要登录或验证时请手工处理。能看到列表后，先用一个关键词、一页试跑。');
      await dataDownload(diagnosticFilename, 'application/json', diagnosticJson, false);
      return;
    }
    if (!finalJobs.length && state.jobs.length) logZeroResultHint(diagnostics);
    const confirmedEmpty = !state.jobs.length && state.pageStats.some(row => row.status === 'no_results');
    if (confirmedEmpty) log('站点明确显示无结果，本轮没有岗位进入过滤。');

    const candidateRecords = classified.map(item => ({
      ...item.job,
      keep: item.keep,
      decision: item.reason,
      pendingDetail: item.pendingDetail,
      parsedSalary: item.salary,
      remoteDecision: item.remote
    }));
    const report = {
      version: VERSION,
      generatedAt: new Date().toISOString(),
      config: state.config,
      statistics,
      jobs: finalJobs,
      candidates: candidateRecords
    };

    const requirementReviewDataset = buildRequirementReviewDataset(finalJobs, state.config, statistics);
    const csv = toCsv(finalJobs);
    const json = JSON.stringify(report, null, 2);
    const requirementReviewJson = JSON.stringify(requirementReviewDataset, null, 2);
    const csvFilename = `boss-job-filter-v${VERSION}-${stamp}.csv`;
    const jsonFilename = `boss-job-filter-report-v${VERSION}-${stamp}.json`;
    const requirementReviewFilename = `boss-job-filter-requirement-review-v${VERSION}-${stamp}.json`;

    state.lastRun = {
      jobs: finalJobs,
      report,
      csv,
      json,
      diagnostics,
      diagnosticJson,
      requirementReviewDataset,
      requirementReviewJson,
      csvFilename,
      jsonFilename,
      diagnosticFilename,
      requirementReviewFilename,
      finishedAt: new Date().toLocaleString()
    };
    await chrome.storage.local.set({ lastRun: state.lastRun });
    await dataDownload(csvFilename, 'text/csv', csv, false);
    await dataDownload(jsonFilename, 'application/json', json, false);
    await dataDownload(diagnosticFilename, 'application/json', diagnosticJson, false);
    await dataDownload(requirementReviewFilename, 'application/json', requirementReviewJson, false);

    el('csv').disabled = false;
    el('json').disabled = false;
    el('requirementReview').disabled = false;
    const reviewGate = requirementReviewDataset.qualityGate;
    const completion = hasUnread || paginationUnverified ? '部分完成（搜索覆盖不完整）'
      : state.detailStats.stopReason ? '部分完成（详情验证超时）'
        : followupNumberUnverified ? '完成（有后续页码未核实）'
        : confirmedEmpty ? '完成（站点明确无结果）' : '完成';
    el('summary').textContent = `${completion}：最终 ${finalJobs.length} 条，完整 JD ${diagnostics.counts.fullJd} 条，Requirement 验收样本 ${reviewGate.selectedCount}/${reviewGate.requiredSampleSize}（${reviewGate.status}）。`;
    log(`Requirement 验收数据：${reviewGate.status}，原始合格 ${reviewGate.eligibleCount} 条，独立合格 ${reviewGate.distinctEligibleCount} 条，近重复排除 ${reviewGate.nearDuplicateCount} 条，已选 ${reviewGate.selectedCount}/${reviewGate.requiredSampleSize}。`);
    log('运行完成，已下载 CSV、完整报告、诊断 JSON 和 Requirement 验收数据集。');
    document.title = `${completion}：筛选出 ${finalJobs.length} 条岗位`;
  }

  globalThis.BossAiRunnerInternals = {
    normalizeRuntimeConfig,
    buildTasks,
    makeUrl,
    recordSearchPage,
    buildSearchCoverage,
    buildEvidenceCoverage,
    salaryDiagnostics,
    reconcileJobSalaries,
    collectSearchPages,
    run,
    remoteQueryFor,
    normalizeJob,
    mergeJobs,
    dedupe,
    classify,
    sortFinalJobs,
    buildStatistics,
    buildRequirementReviewDataset,
    descriptionSimilarity,
    selectDistinctRequirementReviewJobs,
    selectDetailTargets,
    planDetailTargets,
    enrichDetails,
    prioritizeAcceptedTargetsForReview,
    detailCardIdentity,
    uniqueJobsByUrl
  };
  if (globalThis.__BOSS_JOB_FILTER_TEST__) return;

  el('stop').addEventListener('click', () => {
    state.aborted = true;
    el('stop').disabled = true;
    log('正在停止…');
  });

  el('csv').addEventListener('click', () => {
    if (state.lastRun) dataDownload(state.lastRun.csvFilename, 'text/csv', state.lastRun.csv, true);
  });
  el('json').addEventListener('click', () => {
    if (state.lastRun) dataDownload(state.lastRun.jsonFilename, 'application/json', state.lastRun.json, true);
  });
  el('diagnostics').addEventListener('click', () => {
    if (state.latestDiagnostic) dataDownload(state.latestDiagnostic.filename, 'application/json', state.latestDiagnostic.json, true);
  });
  el('requirementReview').addEventListener('click', () => {
    if (state.lastRun) dataDownload(
      state.lastRun.requirementReviewFilename,
      'application/json',
      state.lastRun.requirementReviewJson,
      true
    );
  });

  run().catch(async error => {
    el('summary').textContent = `任务结束：${error.message || error}`;
    log(`错误：${error.stack || error}`);
    document.title = '岗位筛选已停止';

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const emergency = {
      version: VERSION,
      generatedAt: new Date().toISOString(),
      error: {
        name: error?.name || 'Error',
        message: error?.message || String(error),
        stack: error?.stack || ''
      },
      config: state.config,
      counts: {
        rawCardsCollected: state.jobs.length,
        completedPages: state.pageStats.length
      },
      ...salaryDiagnostics(state.jobs, state.jobs),
      pageStats: state.pageStats,
      rawJobs: state.jobs
    };
    try {
      await dataDownload(
        `boss-job-filter-error-v${VERSION}-${stamp}.json`,
        'application/json',
        JSON.stringify(emergency, null, 2),
        false
      );
      log('已自动导出错误现场 JSON，已采集数据不会完全丢失。');
    } catch (downloadError) {
      log(`错误现场导出失败：${downloadError?.message || downloadError}`);
    }
  });
})();
