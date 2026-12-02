# JobLens Collector → Career Agent 接入契约

## 1. 当前接入策略

### MVP

```text
浏览器插件
→ 下载 boss-job-filter-report-*.json
→ Web 上传
→ POST /api/v1/job-imports
```

### P1

```text
浏览器插件
→ POST JobLens Agent API
→ 增量同步
```

---

## 2. 当前 Collector Report 结构

v1.6.10 沿用既有结构（后端保留旧版本兼容）：

```json
{
  "version": "1.6.10",
  "generatedAt": "...",
  "config": {},
  "statistics": {},
  "jobs": [],
  "candidates": []
}
```

Agent 系统优先导入 `jobs`，并按 `JobImport` 完整持久化 `candidates`，作为诊断和后续重新筛选数据；普通 API 只公开 candidate 汇总，不公开 raw。

从 v1.6.8 起，页面给出了薪资但未能核实时，候选报告记录 `salaryDecodeFailed: true`，薪资数值为 `null`，可通过 `salaryOriginalText` 查原证据。诊断不再包含全局 `learnedDigitMap`，改为报告 `digitMapBijectionOk`、`salaryVerifiedFontMapCount`、`salaryDecodeFailedCount` 和最多 10 条 `salaryDecodeMismatchSamples`。没有映射可用时验证通过数为 0。

从 v1.6.0 起，当前岗位快存只在用户核对并确认后提交。报告包含一个 `jobs` 项（`full_jd` 且 `requirementReviewEligible=true`）、空 `candidates`；来源网址不含查询参数或片段，不传整页原始文本。复用 `POST /api/v1/job-imports`，默认本机 `8102`、导入记录在 `3102`；可显式切换到 `8000/3000`，不改变批量同步目标。历史导入快照保留提交的正文，岗位展示仍使用既有文本规范化。

---

## 3. Job 字段映射

Collector 已提供的高价值字段包括：

```text
scope
scopeTypes
searchCities
searchProvinces
searchCityCodes
searchKeyword
hitCount
title
categories
relevanceScore
salary
salaryMinK
salaryMaxK
salaryMonths
annualMinWan
annualMaxWan
area
remoteStatus
remoteConfidence
company
experience
education
skills
tags
publishedAt
recruiterActive
url
collectedAt
rawText
description
descriptionSource
descriptionSelectorTrust
descriptionSanitized
descriptionStartMarker
descriptionStopMarker
descriptionQuality
descriptionLength
descriptionHash
descriptionHasRoleEvidenceSignal
descriptionResponsibilitySignalCount
descriptionRequirementSignalCount
descriptionNoiseCount
detailAttempted
detailSucceeded
requirementReviewEligible
requirementReviewIneligibilityReasons
source
sourceUrl
sourceVersion
```

### 导入原则

1. Collector payload 是外部输入，不直接决定 JobLens internal ID；
2. 完整原始岗位数据保存到 `JobSource.source_raw`；
3. Agent 侧的 skill extraction 不覆盖 Collector 原字段；
4. Derived field 标记提取器版本；
5. Backend 生成、持久化并版本化 internal canonical job key；
6. `remoteStatus` 使用 `confirmed` / `rejected` / `unknown` 三态，不压缩成布尔值；
7. Collector v1.4.x、v1.5.x、v1.6.x 的 JD 质量字段作为 Requirement Extraction 的输入门禁证据，但仍原样保存在 `JobSource.source_raw`；
8. `detailSucceeded=true` 只表示详情页读取成功，不能替代 `requirementReviewEligible=true`。

canonical key v1：

```text
优先：v1:{source}:id:{normalized source job id}
其次：v1:{source}:url:{normalized source URL hash}
兜底：v1:{source}:fingerprint:{company + title + area hash}
```

`canonicalKey` 是 Backend 内部去重字段，不由 Collector 提供，也不进入普通 Job API Response。

### 身份映射

```text
Job.id
= JobLens 生成的内部资源 ID

JobSource.sourceJobId
= 招聘网站 / Collector 提供或从 URL 提取的外部岗位 ID
```

两者禁止复用。外部 ID 只在 `(source, sourceJobId)` 范围内有意义，可以为空，也可能随来源规则变化。

### 远程状态映射

Collector v1.3.1+ 当前已经输出：

```text
remoteStatus: confirmed | rejected | unknown
remoteConfidence: high | medium | low
```

Backend 保留远程状态与置信度；普通“远程岗位”筛选指 `remoteStatus=confirmed`。自 v1.6.9 起，`scopeType`／`scopeTypes` 仅记录搜索范围；`area` 保存采到的地点，不用全国搜索或标题补成“远程”。`confirmed` 表示找到明确办公证据，`rejected` 表示明确不支持异地远程或有到岗／混合办公要求，`unknown` 表示证据缺失、有待核实或仅命中面试、技术服务等非办公语义。只从标题、明确标签、地点字段和可信岗位描述判定，不用整卡 `rawText` 或整页 `detailText`。`remoteEvidence` 留存判定来源字段。旧版报告仍兼容，旧的远程标记不因此自动重判。diagnostics 中 `remoteConfirmed` 使用最终岗位口径，`candidateRemoteConfirmed` 使用全部候选口径。

---

## 4. MVP Import API 建议

```http
POST /api/v1/job-imports
Content-Type: application/json
```

请求：直接上传 Collector report。

响应：

```json
{
  "importId": "...",
  "sourceVersion": "1.4.6",
  "received": 120,
  "created": 85,
  "updated": 30,
  "skipped": 5,
  "errors": []
}
```

---

## 5. Requirement 人工质量验收数据集

Collector v1.4.6 额外导出：

```text
boss-job-filter-requirement-review-v1.4.6-*.json
```

该文件仍符合 Job Import 顶层结构，但 `jobs` 只包含：

```text
descriptionQuality = full_jd
descriptionHasRoleEvidenceSignal = true
requirementReviewEligible = true
detailSucceeded = true
```

`qualityGate.status=ready` 仅表示已选满 20 条独立完整 JD。`eligibleCount` 是原始合格岗位数，`distinctEligibleCount` 是移除近重复 JD 后的独立样本数；门禁依据后者。招聘者资料尾部、卡片摘要、页面正文兜底、纯公司介绍/业务宣传和近重复代招岗位都不能用于凑数。岗位证据由标准职责/要求标题，或足够的职责动作与任职条件支持；被排除的近重复岗位记录在 `excludedNearDuplicates`。

v1.4.6 延续 v1.4.3 的详情配额策略：默认 `detailMode=matched / detailLimit=40` 下，优先为已通过岗位安排最多 30 个详情名额，再为全国远程候选安排剩余名额。报告和诊断通过 `detailTargetsPlannedAccepted / detailTargetsPlannedRemoteCandidates / detailTargetsDeferredAccepted` 记录配额计划；这些字段只解释采集覆盖率，不改变 JD 质量门禁。

## 6. P1 插件同步 API

插件增加：

```text
JobLens API URL
API Token
同步岗位按钮
```

同步建议只发送：

- `jobs`
- `candidates`（可选）
- `config`
- `statistics`
- collector version

不要把 diagnostics 中的大量失败样例默认上传。

---

## 7. 向后兼容

Agent Importer 当前显式支持 `1.3.1`、`1.4.0`–`1.4.9`、`1.5.0` 和 `1.6.0`–`1.6.10`，未来仍不应把业务代码强耦合到单一版本。

建议：

```text
CollectorAdapterV1
CollectorAdapterV2
```

Importer 根据 report.version 选择 adapter。
