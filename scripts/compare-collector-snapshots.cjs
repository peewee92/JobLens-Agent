#!/usr/bin/env node
'use strict';

const { createHash } = require('node:crypto');
const { readFileSync, existsSync } = require('node:fs');
const { basename, dirname, join } = require('node:path');
require('../apps/collector-extension/lib.js');
const { currentBossJobUrl } = globalThis.BossJobFilterLib;

const digest = text => createHash('sha256').update(text).digest('hex');
const knownStatus = new Set(['read', 'repeated', 'last_page', 'no_results', 'unready', 'read_failed', 'blocked']);

function snapshot(report, diagnostics) {
  const rows = Array.isArray(report) ? report : report?.jobs;
  if (!Array.isArray(rows)) throw new Error('输入须为岗位数组或包含 jobs 的报告，诊断文件不能代替报告。');
  const jobs = new Map();
  let withoutIdentity = 0;
  let duplicateRows = 0;
  for (const row of rows) {
    const url = currentBossJobUrl(row?.sourceUrl || row?.url || row?.link);
    if (!url) {
      withoutIdentity += 1;
      continue;
    }
    if (jobs.has(url)) duplicateRows += 1;
    else jobs.set(url, { bodies: new Set(), fullBodies: new Set() });
    const item = jobs.get(url);
    const description = typeof row.description === 'string' && row.description.normalize('NFKC').replace(/\s+/gu, ' ').trim();
    if (description) {
      const hash = digest(description);
      item.bodies.add(hash);
      if (row.descriptionQuality === 'full_jd' && row.requirementReviewEligible === true) item.fullBodies.add(hash);
    }
  }
  const pages = Array.isArray(diagnostics?.pageStats) ? diagnostics.pageStats : null;
  const pageStatuses = pages ? Object.fromEntries([...knownStatus, 'unknown'].map(status => [status, 0])) : null;
  for (const page of pages || []) pageStatuses[knownStatus.has(page?.status) ? page.status : 'unknown'] += 1;
  return {
    jobs,
    summary: {
      version: report.version || null,
      generatedAt: report.generatedAt || null,
      keywords: Array.isArray(report.config?.keywords) ? report.config.keywords : null,
      recordedPageAttempts: pages?.length ?? null,
      pageStatuses,
      distinctJobs: jobs.size,
      duplicateRows,
      withoutIdentity
    }
  };
}

function compareSnapshots(before, after) {
  const groups = { newToSnapshot: [], repeated: [], bodyChanged: [], insufficientEvidence: [] };
  const noVerifiedBody = item => item.bodies.size !== 1 || !item.fullBodies.size;
  for (const [url, current] of after.jobs) {
    const old = before.jobs.get(url);
    const id = digest(url).slice(0, 12);
    groups[old ? 'repeated' : 'newToSnapshot'].push(id);
    if (old && old.bodies.size === 1 && current.bodies.size === 1
      && !old.bodies.has(current.bodies.values().next().value)) groups.bodyChanged.push(id);
    if (noVerifiedBody(current) || (old && noVerifiedBody(old))) groups.insufficientEvidence.push(id);
  }
  for (const group of Object.values(groups)) group.sort();
  return {
    before: before.summary,
    after: after.summary,
    counts: Object.fromEntries(Object.entries(groups).map(([key, ids]) => [key, ids.length])),
    groups
  };
}

function loadSnapshot(path) {
  const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const report = readJson(path);
  const name = basename(path);
  const diagnosticPath = name.startsWith('boss-job-filter-report-')
    ? join(dirname(path), name.replace('-report-', '-diagnostics-')) : null;
  const diagnostics = diagnosticPath && existsSync(diagnosticPath) ? readJson(diagnosticPath) : null;
  return snapshot(report, diagnostics?.version === report.version ? diagnostics : null);
}

if (require.main === module) {
  const paths = process.argv.slice(2);
  try {
    if (paths.length !== 2) throw new Error('用法：node scripts/compare-collector-snapshots.cjs <旧报告.json> <新报告.json>');
    process.stdout.write(JSON.stringify(compareSnapshots(...paths.map(loadSnapshot)), null, 2) + '\n');
  } catch (error) {
    // Never print invalid JSON fragments: they may include a real job body.
    console.error(error instanceof SyntaxError ? '输入文件不是有效 JSON。' : error.message);
    process.exitCode = 1;
  }
}

module.exports = { snapshot, compareSnapshots };
