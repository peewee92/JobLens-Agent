(() => {
  'use strict';

  const {
    currentBossJobUrl,
    MAX_CAPTURED_DESCRIPTION_CHARS,
    clean,
    decodeBossText,
    decodeBossMultilineText,
    extractJobDescriptionSegment,
    assessDescriptionQuality,
    findSalaryInText,
    parseSalary,
    PUA_DIGITS,
    PUA_PATTERN,
    isSalaryDigitMap,
    resolveSalaryEvidence,
    detectRemote,
    parseRecruiterActivity,
    extractSkills
  } = globalThis.BossJobFilterLib;

  const TEXT_ATTRS = [
    'aria-label',
    'title',
    'data-salary',
    'data-job-salary',
    'data-pay',
    'data-wage',
    'data-label',
    'data-text'
  ];

  function getElementText(element) {
    if (!element) return '';
    const values = [];
    const seen = new Set();
    const push = raw => {
      const value = decodeBossText(raw || '').text;
      if (!value || seen.has(value)) return;
      seen.add(value);
      values.push(value);
    };
    push(element.innerText || element.textContent);
    for (const attr of TEXT_ATTRS) push(element.getAttribute?.(attr));
    return clean(values.join(' '));
  }

  function pickText(root, selectors) {
    for (const selector of selectors) {
      const element = root.querySelector(selector);
      const text = getElementText(element);
      if (text) return text;
    }
    return '';
  }

  function collectText(root, selectors) {
    const values = [];
    for (const selector of selectors) {
      for (const element of root.querySelectorAll(selector)) {
        const text = getElementText(element);
        if (text && !values.includes(text)) values.push(text);
      }
    }
    return values.join(' / ');
  }

  function escapeRegExp(value = '') {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function findAreaInText(text = '', meta = {}) {
    const normalized = decodeBossText(text).text;
    const cityName = clean(meta.cityName || (meta.scopeType === 'city' ? meta.scope : ''));
    const patterns = [];
    if (cityName) {
      patterns.push(new RegExp(`(${escapeRegExp(cityName)}(?:市)?(?:[·\\-\\s][\u4e00-\u9fa5]{1,16}){0,3})`));
    }
    patterns.push(
      /([\u4e00-\u9fa5]{2,10}(?:市)?[·][\u4e00-\u9fa5]{1,16}(?:[·][\u4e00-\u9fa5]{1,16}){0,2})/,
      /(全国|不限地点|远程办公|居家办公|全远程)/
    );
    for (const pattern of patterns) {
      const match = normalized.match(pattern);
      if (match) return clean(match[0]);
    }
    return '';
  }

  const RECOMMENDATIONS = '.recommend-job, .job-recommend, .similar-job, aside';
  const JOB_LINK_SELECTOR = 'a[href*="/job_detail/"]';
  const NEW_LIST_SELECTOR = '.page-jobs-main .job-recommend-result .job-list-container > ul.rec-job-list';
  const NEW_CARD_SELECTOR = ':scope > .card-area > .job-card-wrap > li.job-card-box';
  const NEW_TITLE_SELECTOR = '.job-info .job-title > a.job-name[href*="/job_detail/"]';
  const VERIFICATION_TEXT = /安全验证|请完成验证|滑动验证|访问过于频繁|异常访问|系统检测到异常/;
  const visible = node => node.getClientRects().length > 0
    && !node.closest('[hidden], [aria-hidden="true"]')
    && getComputedStyle(node).visibility === 'visible';
  const allVisible = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const visibleText = node => clean(node?.innerText || '');

  // Full glyph equality, not OCR or similarity. The key represents an exact cropped
  // alpha mask at a fixed size in this browser; translations and side bearings don't matter.
  function glyphKey(ctx, font, char) {
    ctx.font = font;
    ctx.clearRect(0, 0, 96, 96);
    ctx.fillText(char, 10, 76);
    const pixels = ctx.getImageData(0, 0, 96, 96).data;
    let x0 = 96, x1 = -1, y0 = 96, y1 = -1;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] <= 127) continue;
      const offset = (i - 3) / 4;
      const x = offset % 96;
      const y = Math.floor(offset / 96);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    if (x1 < 0 || x0 === 0 || y0 === 0 || x1 === 95 || y1 === 95) return '';
    let mask = '';
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) mask += pixels[(y * 96 + x) * 4 + 3] > 127 ? '1' : '0';
    }
    return `${x1 - x0 + 1}x${y1 - y0 + 1}:${mask}`;
  }

  function readSalaryDigitMap(node, cache) {
    if (!document.fonts || document.fonts.status !== 'loaded' || !document.createTreeWalker) return null;
    try {
      // Salary spans can contain differently styled children. Only use a single
      // actual style for all encoded digits in this node.
      const fonts = new Set();
      const walker = document.createTreeWalker(node, 4); // SHOW_TEXT
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (!PUA_PATTERN.test(text.nodeValue) || !visible(text.parentElement)) continue;
        const style = getComputedStyle(text.parentElement);
        if ((style.fontVariantNumeric && style.fontVariantNumeric !== 'normal')
          || (style.fontFeatureSettings && style.fontFeatureSettings !== 'normal')
          || (style.fontVariationSettings && style.fontVariationSettings !== 'normal')) return null;
        fonts.add(`${style.fontStyle} ${style.fontWeight} 64px ${style.fontFamily}`);
      }
      if (fonts.size !== 1) return null;
      const [font] = fonts;
      if (cache.has(font)) return cache.get(font);
      if (!document.fonts.check(font, PUA_DIGITS + '0123456789')) return null;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 96;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      const prefix = font.slice(0, font.indexOf('64px ') + 5);
      const references = new Map();
      for (const referenceFont of new Set([font, ...['Arial', 'sans-serif', 'Roboto', 'system-ui', 'monospace'].map(family => prefix + family)])) {
        for (const digit of '0123456789') {
          const key = glyphKey(ctx, referenceFont, digit);
          if (!key) continue;
          if (!references.has(key)) references.set(key, digit);
          else if (references.get(key) !== digit) references.set(key, null);
        }
      }
      const map = Object.fromEntries([...PUA_DIGITS].map(char => [char, references.get(glyphKey(ctx, font, char))]));
      const verified = isSalaryDigitMap(map) ? map : null;
      cache.set(font, verified);
      return verified;
    } catch {
      return null;
    }
  }

  async function waitForSalaryFonts() {
    if (!document.fonts || document.fonts.status === 'loaded') return;
    let timer;
    try {
      await Promise.race([document.fonts.ready, new Promise(resolve => { timer = setTimeout(resolve, 600); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  function readSalary(nodes, context, cache = new Map()) {
    const primary = [];
    for (const { node, source } of nodes) {
      const text = visibleText(node).replace(/^薪资[：:]\s*/, '');
      if (text) primary.push({ text, source, digitMap: PUA_PATTERN.test(text) ? readSalaryDigitMap(node, cache) : null });
      for (const attr of ['data-salary', 'data-job-salary', 'data-pay', 'data-wage', 'aria-label', 'title']) {
        const text = clean(node.getAttribute?.(attr)).replace(/^薪资[：:]\s*/, '');
        if (text && !PUA_PATTERN.test(text)) primary.push({ text, source: `attribute:${attr}` });
      }
    }
    return resolveSalaryEvidence(primary, context);
  }

  function salaryNodes(card, selectors) {
    const nodes = new Map();
    for (const selector of selectors) {
      for (const node of [...allVisible(card, selector), card.querySelector(selector)].filter(Boolean)) {
        if (visible(node) && !node.closest(RECOMMENDATIONS) && !nodes.has(node)) nodes.set(node, `selector:${selector}`);
      }
    }
    return [...nodes].map(([node, source]) => ({ node, source }));
  }

  function hasBlockingOverlay() {
    return VERIFICATION_TEXT.test(document.title) || /登录后查看职位/.test(document.title)
      || /^\/web\/user(?:\/(?:login|register))?\/?$|^\/(?:wapi\/)?(?:security|captcha)(?:\/|$)/i.test(location.pathname)
      || allVisible(document, '.geetest_panel, .captcha-container, .security-check, #captcha, .login-dialog, .login-modal, .job-login-mask').length > 0
      || allVisible(document, '[role="dialog"], .boss-popup__title').some(node =>
        VERIFICATION_TEXT.test(visibleText(node)) || /请登录|登录后/.test(visibleText(node)));
  }

  async function autoScroll(canScroll) {
    const maxSteps = 8;
    let previousHeight = 0;
    for (let i = 1; i <= maxSteps; i += 1) {
      if (!canScroll()) return;
      const height = document.body.scrollHeight;
      window.scrollTo(0, Math.floor(height * i / maxSteps));
      await new Promise(resolve => setTimeout(resolve, 380));
      if (height === previousHeight && i >= 5) break;
      previousHeight = height;
    }
    if (!canScroll()) return;
    window.scrollTo(0, 0);
    await new Promise(resolve => setTimeout(resolve, 700));
  }

  // 页脚/导航里存在 href="/job_detail/" 的空锚点，它的最近祖先是整块站点导航，
  // 会被当成一条岗位抓进来（实测导出了 title=职位搜索 的假卡片）。
  const JOB_DETAIL_HREF = /\/job_detail\/[A-Za-z0-9~_-]{6,}\.html/;

  function isJobDetailHref(href = '') {
    return JOB_DETAIL_HREF.test(String(href ?? '').split('?')[0]);
  }

  function getCardForAnchor(anchor) {
    return anchor.closest(
      '.job-card-wrapper, .job-card-box, li, article, [class*="job-card"]'
    ) || anchor.parentElement;
  }

  function searchContextMatches(meta) {
    const params = new URL(location.href).searchParams;
    return location.origin === 'https://www.zhipin.com' && location.pathname === '/web/geek/jobs'
      && params.get('query') === meta.searchQuery && params.get('city') === String(meta.cityCode)
      && Number(params.get('page') || 1) === meta.page;
  }

  function extractList(meta = {}) {
    let layout = null;
    const pageFailure = (pageState, issue = '') => ({ jobs: [], pageState, issue, layout, blocked: pageState === 'blocked' });
    if (hasBlockingOverlay()) return pageFailure('blocked');
    if (!searchContextMatches(meta)) return pageFailure('unready', 'search_context_mismatch');

    if (document.readyState === 'loading') return pageFailure('unready', 'document_loading');
    const outsideRecommendations = node => !node.closest(RECOMMENDATIONS);
    const legacyLists = allVisible(document, '.job-list-box').filter(outsideRecommendations);
    const newLists = allVisible(document, NEW_LIST_SELECTOR).filter(outsideRecommendations);
    const lists = [...new Set([...legacyLists, ...newLists])];
    if (lists.length > 1) return pageFailure('unready', 'main_list_ambiguous');
    const hasSearchInput = allVisible(document, 'input').some(node => clean(node.value) === clean(meta.searchQuery));
    if (!lists.length) {
      const hasJobLinks = allVisible(document, JOB_LINK_SELECTOR).some(node =>
        outsideRecommendations(node) && currentBossJobUrl(node.href));
      if (hasJobLinks) return pageFailure('unready', 'main_list_unrecognized');
      return pageFailure('unready', hasSearchInput ? 'search_shell_without_results' : 'main_list_unavailable');
    }
    const list = lists[0];
    const newLayout = newLists.includes(list);
    layout = newLayout ? 'rec_job_list' : 'job_list_box';
    if (newLayout && !hasSearchInput) return pageFailure('unready', 'visible_query_mismatch');
    // Observe standard semantics when supplied. Do not infer the active page
    // from the URL or guess site-specific controls.
    const activePages = allVisible(list.closest('main') || list.parentElement || list, 'nav [aria-current="page"]').filter(node => !node.closest(RECOMMENDATIONS));
    const activePage = activePages.length === 1 ? activePages[0] : null;
    const label = visibleText(activePage);
    const observedPage = /^\d{1,3}$/.test(label) && Number(label) > 0 ? Number(label) : null;
    if (observedPage !== null && observedPage !== meta.page) {
      return { ...pageFailure('unready', 'visible_page_mismatch'), observedPage };
    }
    const next = observedPage !== null ? activePage.closest('nav')?.querySelector('[rel~="next"]') : null;
    const lastPage = Boolean(next && visible(next)
      && (next.disabled === true || next.getAttribute('aria-disabled') === 'true'));

    const selectors = {
      title: ['.job-name', '.job-title', '[class*="job-name"]', '[class*="job-title"]'],
      area: [
        '.job-area',
        '.job-location',
        '.company-location',
        '[class*="job-area"]',
        '[class*="job-location"]',
        '[class*="company-location"]'
      ],
      company: ['.company-name', '[class*="company-name"]', '.boss-name', '[class*="company"] a'],
      tags: [
        '.tag-list span',
        '.job-info span',
        '[class*="tag-list"] span',
        '[class*="job-info"] span',
        '[class*="tag"]'
      ]
    };

    const usableLink = anchor => outsideRecommendations(anchor) && currentBossJobUrl(anchor.href);
    const anchors = newLayout ? [] : allVisible(list, JOB_LINK_SELECTOR).filter(usableLink);
    const cardFor = new Map(anchors.map(anchor => [anchor, getCardForAnchor(anchor)]).filter(([, card]) =>
      card && card !== list && list.contains(card)));
    if (newLayout) {
      // In the split UI, the right-hand detail and its "more jobs" link are siblings, not cards.
      for (const card of allVisible(list, NEW_CARD_SELECTOR).filter(outsideRecommendations)) {
        const titles = allVisible(card, NEW_TITLE_SELECTOR).filter(usableLink);
        if (titles.length !== 1 || !visibleText(titles[0])) continue;
        anchors.push(titles[0]);
        cardFor.set(titles[0], card);
      }
    }
    const cards = [...new Set(cardFor.values())];
    const salaryMapCache = new Map();
    const seen = new Set();
    const jobs = [];
    let puaCards = 0;


    for (const anchor of anchors) {
      const url = currentBossJobUrl(anchor.href);
      if (seen.has(url)) continue;
      const card = cardFor.get(anchor);
      if (!card) continue;

      const originalRawText = newLayout ? visibleText(card) : clean(card.innerText || card.textContent);
      const rawText = originalRawText;
      if (!rawText) continue;
      if (PUA_PATTERN.test(originalRawText)) puaCards += 1;

      const visibleField = key => {
        const node = card.querySelector(key);
        return node && visible(node) && outsideRecommendations(node) ? decodeBossText(visibleText(node)).text : '';
      };
      let title = newLayout ? decodeBossText(visibleText(anchor)).text
        : pickText(card, selectors.title) || getElementText(anchor);
      let area = newLayout ? visibleField('.company-location') || visibleField('.job-location')
        : pickText(card, selectors.area);
      const company = newLayout ? visibleField('.company-name') || visibleField('a[href*="/gongsi/"]')
        : pickText(card, selectors.company);
      const tags = newLayout ? allVisible(card, '.tag-list li').filter(outsideRecommendations).map(visibleText).join(' | ')
        : collectText(card, selectors.tags);
      const salaryResult = readSalary(
        salaryNodes(card, newLayout ? ['.job-salary'] : ['.job-salary', '.salary', '[class~="salary"]', '[data-salary]', '[data-job-salary]']),
        { title: visibleText(anchor), tags: allVisible(card, '.tag-list li, .tag-list span').filter(outsideRecommendations).map(visibleText) },
        salaryMapCache
      );

      if (!newLayout && (!area || area.length > 100)) area = findAreaInText(rawText, meta);
      if (!newLayout && (!title || title.length > 140)) {
        const chunks = rawText.split(/\s{2,}|\n/).map(clean).filter(Boolean);
        title = chunks.find(chunk => (
          chunk.length <= 90
          && !findSalaryInText(chunk)
          && !/(经验|学历|公司|招聘者|远程)/.test(chunk)
          && !(meta.cityName && chunk.includes(meta.cityName))
        )) || title;
      }
      if (!title) continue;

      const experience = (rawText.match(/(经验不限|在校\/应届|应届生|1年以内|1-3年|3-5年|5-10年|10年以上)/) || [])[1] || '';
      const education = (rawText.match(/(学历不限|初中及以下|中专\/中技|高中|大专|本科|硕士|博士)/) || [])[1] || '';
      const remote = detectRemote({ title, area, tags, rawText });
      const recruiterActive = parseRecruiterActivity(rawText).label;

      seen.add(url);
      jobs.push({
        ...meta,
        title,
        ...salaryResult,
        area,
        company,
        experience,
        education,
        tags,
        remoteMatched: remote.matched,
        remoteStatus: remote.status,
        remoteConfidence: remote.confidence,
        remoteEvidence: remote.evidence,
        recruiterActive,
        url,
        rawText,
        originalRawText,
        collectedAt: new Date().toISOString()
      });
    }

    const pageText = visibleText(list);
    const explicitEmpty = anchors.length === 0
      && /^(?:暂无(?:相关)?(?:职位|岗位)|未找到(?:相关)?(?:职位|岗位)|没有找到(?:相关)?(?:职位|岗位))[。！!]?$/.test(pageText);
    const blocked = anchors.length === 0 && VERIFICATION_TEXT.test(pageText);
    return {
      jobs: blocked ? [] : jobs,
      blocked,
      layout,
      pageState: blocked ? 'blocked' : jobs.length ? 'read' : explicitEmpty ? 'no_results' : 'unready',
      issue: !jobs.length && !explicitEmpty && !blocked ? 'no_readable_cards' : '',
      observedPage,
      lastPage,
      salarySamples: jobs.map(job => `${job.salary || '空'} [${job.salarySource}]`).slice(0, 8),
      extraction: {
        anchors: anchors.length,
        uniqueCards: cards.length,
        puaCards
      }
    };
  }

  async function scrapeSearchPage(meta) {
    // Navigation complete does not imply that the search application has rendered.
    // Wait on the same page for 16 half-second ticks; never scroll an unread shell.
    await waitForSalaryFonts();
    let result = extractList(meta);
    for (let tick = 0; result.pageState === 'unready' && tick < 16; tick += 1) {
      await new Promise(resolve => setTimeout(resolve, 500));
      result = extractList(meta);
    }
    if (result.pageState !== 'read') return result;
    if (result.layout === 'rec_job_list') {
      if (document.fonts?.status === 'loading') {
        await waitForSalaryFonts();
        return extractList(meta);
      }
      return result;
    }
    await autoScroll(() => searchContextMatches(meta) && !hasBlockingOverlay());
    await waitForSalaryFonts();
    return extractList(meta);
  }

  function captureCurrentJob(expectedUrl) {
    return readCurrentJob(expectedUrl);
  }

  function extractDetail(meta = {}) {
    const result = readCurrentJob(meta.url, { bulk: true, expectedTitle: meta.title });
    if (result.status === 'blocked') return { blocked: true };
    if (result.status === 'conflict') return { error: `岗位详情来源冲突（${result.reason}），未使用该页字段` };
    if (result.status !== 'preview' || !result.job.description) return { error: '岗位详情尚未就绪或地址已变化' };
    return { ...result.job, collectedAt: new Date().toISOString() };
  }

  // Bulk and quick save use the same visible, identifiable job, never the whole page.
  function readCurrentJob(expectedUrl, { bulk = false, expectedTitle } = {}) {
    const all = allVisible;
    const pageUrl = currentBossJobUrl(location.href);
    if (hasBlockingOverlay()) return { status: 'blocked' };
    if (!expectedUrl) return { status: 'unsupported' };
    if (pageUrl !== expectedUrl) return { status: 'changed' };
    if (document.readyState === 'loading') return { status: 'unready' };

    const recommended = '.recommend-job, .job-recommend, .job-card-wrapper, .job-card-box, .similar-job, aside';
    // Company introductions reuse .job-sec-text inside .job-detail, but are not a second JD.
    const outsideDescription = `${recommended}, .job-detail-company`;
    const banners = all(document, '.job-banner').filter(node => !node.closest(recommended));
    const descriptions = all(document, '.job-detail-section .job-sec-text, .job-detail .job-sec-text')
      .filter(node => !node.closest(outsideDescription));
    const conflict = reason => ({ status: 'conflict', reason });
    if (banners.length > 1) return conflict('多个岗位头部');
    if (descriptions.length > 1) return conflict('多个岗位描述');
    if (!banners.length) return { status: 'unready' };
    const banner = banners[0];
    if (all(banner, recommended).length) return conflict('岗位头部混入推荐内容');
    const identities = [
      ...document.querySelectorAll('link[rel="canonical"]'),
      ...all(banner, 'a[href*="/job_detail/"]')
    ];
    if (identities.some(node => currentBossJobUrl(node.href) !== pageUrl)) return conflict('详情页面的岗位链接不一致');
    const titles = all(banner, 'h1');
    const companies = [...new Set(all(document, [
      '.sider-company .company-info a[href*="/gongsi/"]',
      '.sider-company .company-info .company-name',
      '.job-banner .company-name',
      '.job-detail .company-info a[href*="/gongsi/"]'
    ].join(', ')).filter(node => !node.closest('.recommend-job, .job-recommend, .job-card-wrapper, .job-card-box, .similar-job'))
      .map(visibleText).filter(Boolean))];
    if (titles.length > 1) return conflict('多个岗位标题');
    if (companies.length > 1) return conflict('公司来源不一致');
    const title = decodeBossText(visibleText(titles[0])).text;
    if (title && expectedTitle && title !== decodeBossText(expectedTitle).text) {
      return conflict('列表与详情标题不一致');
    }
    const company = companies[0] || '';
    if (!title || (!bulk && !company) || title.normalize('NFKC').length > 255 || company.normalize('NFKC').length > 255) {
      return { status: 'unready' };
    }

    const node = descriptions[0];
    if (node && all(node, outsideDescription).length) return conflict('岗位描述混入其他区域');
    const section = node?.closest('.job-detail-section') || node;
    const layout = node ? getComputedStyle(node) : null;
    const raw = decodeBossMultilineText(node?.innerText || '').text;
    const folded = Boolean(node && (
      node.closest('.job-sec-text.is-collapsed, .job-sec-text.collapsed')
      || (node.scrollHeight > node.clientHeight && (Number(layout.webkitLineClamp) > 0 || /^(?:hidden|clip)$/.test(layout.overflowY)))
      || all(section, 'a, button, [role="button"], .show-more, .expand-btn, .text-more').some(control =>
        /^(?:展开(?:全文|全部|更多|职位描述)?|查看(?:完整|全部|更多)(?:职位|岗位)?描述|查看全文|显示更多)[\s›»>]*$/.test(visibleText(control)))
    ));
    const segment = extractJobDescriptionSegment(
      raw.replace(/\n\s*(?:展开全文|查看全文|显示更多|收起)\s*$/u, '')
    );
    const cropped = segment.text.length > MAX_CAPTURED_DESCRIPTION_CHARS;
    const description = segment.text.slice(0, MAX_CAPTURED_DESCRIPTION_CHARS);
    const provenance = {
      descriptionSource: node ? 'selector:.job-sec-text' : '',
      descriptionSelectorTrust: node ? 'trusted' : '',
      descriptionSanitized: segment.sanitized,
      descriptionStartMarker: segment.startMarker,
      descriptionStopMarker: segment.stopMarker,
      detailAttempted: true,
      detailSucceeded: Boolean(node && raw),
      requirementReviewIneligibilityReasons: [
        ...(folded ? ['visible_description_folded'] : []),
        ...(cropped ? ['description_capture_limit'] : [])
      ]
    };
    const quality = assessDescriptionQuality({ description, ...provenance });
    const areaText = visibleText(all(banner, '.job-info .text-city, .job-info .job-area, .job-info .job-location')[0]);
    const area = areaText && areaText.normalize('NFKC').length <= 255 ? areaText : null;
    const salary = readSalary(all(banner, '.name .salary, .job-salary, .salary')
      .map(node => ({ node, source: 'detail_salary' })), { title: visibleText(titles[0]) });
    const numbers = parseSalary(salary.salary);
    const remote = detectRemote({ title, area, description });
    if (currentBossJobUrl(location.href) !== pageUrl) return { status: 'changed' };
    return { status: 'preview', job: {
      url: pageUrl, title, company, area, ...salary, salaryMinK: numbers.minK, salaryMaxK: numbers.maxK,
      description, ...provenance, ...quality,
      remoteStatus: remote.status, remoteConfidence: remote.confidence,
      skills: extractSkills({ description }),
      ...(bulk ? {
        recruiterActive: parseRecruiterActivity(visibleText(banner)).label,
        publishedAt: (visibleText(banner).match(/发布于\s*([^\s]{2,20})/) || [])[1] || ''
      } : {})
    } };
  }

  globalThis.BossAiContentInternals = {
    findAreaInText,
    escapeRegExp,
    getElementText,
    isJobDetailHref,
    captureCurrentJob,
    extractDetail,
    extractList,
    scrapeSearchPage,
    readSalaryDigitMap
  };
  if (globalThis.__BOSS_JOB_FILTER_TEST__) return;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'PING') {
      sendResponse({ ok: true, version: globalThis.BossJobFilterLib.VERSION });
      return;
    }

    if (message?.type === 'CAPTURE_CURRENT_JOB') {
      waitForSalaryFonts().then(() => sendResponse(captureCurrentJob(message.expectedUrl)))
        .catch(() => sendResponse({ status: 'unready' }));
      return true;
    }

    if (message?.type === 'SCRAPE_PAGE') {
      scrapeSearchPage(message.meta || {}).then(sendResponse).catch(() => sendResponse({
        jobs: [],
        blocked: false,
        salarySamples: [],
        error: true,
        issue: 'content_read_failed'
      }));
      return true;
    }

    if (message?.type === 'SCRAPE_DETAIL') {
      (async () => {
        await new Promise(resolve => setTimeout(resolve, 900));
        await waitForSalaryFonts();
        sendResponse(extractDetail(message.meta || {}));
      })().catch(error => sendResponse({
        blocked: false,
        error: String(error),
        stack: error?.stack || ''
      }));
      return true;
    }
  });
})();
