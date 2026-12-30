# JobLens Agent

**收藏了一批岗位之后，哪些值得先投？还缺什么证据？下一步准备什么？**

JobLens 是一个求职工作台。它把岗位要求和已确认的经历放在一起，帮你比较不同岗位，看看哪些要求有依据、哪些还要核实、哪些存在明确冲突。选定目标后，可以把下一步拆成准备任务，保存材料、记录进度；补充新事实后，再更新原来的分析。它不把匹配分数当成录用概率，也不替你投递或联系招聘方。

[![CI](https://github.com/peewee92/JobLens-Agent/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/peewee92/JobLens-Agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**[公开演示（无需登录）](https://joblens-demo-web.vercel.app/sample)** · [私有工作区（需登录）](https://joblens-agent.vercel.app/) · [本地启动](#本地启动) · [项目演进](#项目演进)

**当前版本：**[公开演示](https://joblens-demo-web.vercel.app/sample)无需登录，仅使用合成样例，已禁用真实模型与公开自带模型（BYOK）；[私有工作区（需登录）](https://joblens-agent.vercel.app/)仅支持已开通的账号登录，暂不支持自助注册。私有工作区的简历解析、岗位匹配及准备建议使用用户自行配置的模型；生成内容需要本人核对。[已知问题与后续工作](docs/release/STATUS.md#已知问题与下一步尚未修复)。

[历史操作录屏](https://github.com/peewee92/JobLens-Agent/releases/download/v0.1.0-public-preview.2/joblens-public-demo.mp4)（[2026-11-02 发布](https://github.com/peewee92/JobLens-Agent/releases/tag/v0.1.0-public-preview.2) · 网页版本 `0.1.0-public-preview.2+69c9a4f` · 约 39 秒）

## 选一种方式开始

| 我想…… | 从这里开始 | 数据和模型 |
| --- | --- | --- |
| 免登录体验公开演示 | [公开演示](https://joblens-demo-web.vercel.app/sample) | 无需登录、合成样例、禁用真实模型与公开 BYOK；会话过期或服务重启后重置 |
| 用自己的经历和岗位找工作 | [本地正式版](#用自己的资料和岗位)，运行 `python3 scripts/local.py` | 独立持久库；网页连接自己的模型，逐步授权 |
| 在线上使用私有工作区 | [私有工作区（需登录）](https://joblens-agent.vercel.app/) | 仅限已开通账号登录；暂不支持自助注册。使用自己的模型，按次确认 |
| 验证演示隔离或查看源码 | `python3 scripts/demo.py` | 独立样本库，不读个人数据库，不调用在线模型 |

## 本地启动

需要 Python 3.12+、`uv`、Node.js 22（与 CI 一致）和 pnpm 10.33.2。在仓库根目录首次安装依赖：

```bash
(cd services/backend && uv sync --locked)
(cd apps/web && pnpm install --frozen-lockfile)
```

然后按目的选一条启动命令。前后端一次启动，只监听本机；以终端打印的网址为准。

| 模式 | 启动命令 | 默认网页 |
| --- | --- | --- |
| 离线演示 | `python3 scripts/demo.py` | `http://127.0.0.1:3100` |
| 正式使用 | `python3 scripts/local.py` | `http://127.0.0.1:3102` |

- **演示**每次默认新建临时目录；用退出时打印的命令可恢复同一次演示。加 `--empty` 可从空白样本库开始，但不会因此获得真实岗位的完整提取能力。
- **正式版**默认写入 `data/local/personal`，重启仍使用该目录。要做隔离验收，传入 `--directory /绝对路径/新的空目录`。脚本只初始化空目录或升级自己创建的库，不会自动接管其他数据库；已有旧库先[验证副本](services/backend/README.md#先检查就绪再验证副本)。
- **端口占用**时，为启动命令添加空闲的 `--backend-port` 和 `--web-port`；不需要停止其他应用。

### 仅限开发验证：独立演示环境

1. 从首页选择并比较三个岗位。样本中，Python 后端岗有证据支持，TypeScript 岗证据不足，要求至少 5 年经验的岗位与已确认的 2 年总工作经验冲突。
2. 打开每个岗位的判断依据，确认一个值得准备的目标，将分析和材料保存到工作区。
3. 开始一项准备行动并刷新，确认进度仍在。想继续验证：提交一条支持 Docker 要求的**合成事实**，人工确认后更新原目标；可对照新旧报告，覆盖变好不代表名次一定上升。

## 用自己的资料和岗位

1. **我的背景。** 上传文本型 PDF、DOCX、Markdown、TXT，或粘贴简历文字。读取文件不调用模型。点「AI 解析简历」，核对发送范围并确认后生成可编辑草稿。核对经历、技能和求职方向再保存；也可手动录入。
2. **我的岗位。** 导入 BOSS 插件的「完整报告」JSON，或粘贴招聘描述。导入、去重、筛选不调用模型。勾选最多 5 个岗位，先授权逐条提取要求，对照原文逐条确认，随后另行授权个性化匹配。明确冲突和缺少证据分开呈现。查看或排序已保存的分析不会发送新请求。
3. **我的准备。** 从匹配结果点击「开始准备」，确认一次请求，同时生成简历修改建议、面试准备和清单。保存的是建议，不会被自动写成职业经历；不做招聘平台投递跟踪。

**连接模型：**首次使用 AI 时或在「账号设置」填写兼容 OpenAI 的公网 HTTPS 服务地址、模型名称和自己的 API Key。支持 Chat Completions 和 Responses；服务需支持结构化输出。保存连接不发送测试请求。密钥仅在当前服务进程内存中，断开、退出、闲置 30 分钟、连接满 2 小时或重启后需要重填。没有密钥可整理资料和查看已保存的结果。

**费用：**解析 1 份简历、提取 5 个岗位、匹配 5 个岗位、准备其中 1 个岗位，各最多 1、5、5、1 次，共最多 12 次。实际费用由用户的模型账户承担。结果未知时先查询原请求，不自动重复调用；仍有效的结果优先复用。

### 本地模型网关联调

[tiny-llm-gateway](https://github.com/peewee92/tiny-llm-gateway) 是独立的 OpenAI 兼容网关，负责转发、限流和积分流水；JobLens 仍负责岗位授权与原文证据，不共享数据库。

https://github.com/user-attachments/assets/c1277cd2-24b9-46fa-bd58-3ce4910733e3

**60 秒网页联调：从启动网关到核对积分**（[独立播放存档页](https://github.com/peewee92/tiny-llm-gateway/issues/1) · [MP4 下载备档 `demo-walkthrough-v3`](https://github.com/peewee92/tiny-llm-gateway/releases/tag/demo-walkthrough-v3)）

先在网关调试台试发一条模拟请求（会话 A：`100 → 99`），再为 JobLens 新建单次授权会话 B（`100`）；导入脱敏岗位并授权解析一次，逐字核对原文证据，再回到会话 B 查看积分流水（预扣 5 分、返还 3 分，`100 → 98`）。全程仅使用本机模拟模型与脱敏岗位，不展示密钥。片头的 `candidate`、`review.patch`、`start-mock` 为录制环境辅助工具，不是克隆后需执行的命令。*注：本片录制于 RC2 本地候选正常流程；后续 RC4.1 关于慢缓存回源、上游 `408`/`upstream_timeout` 批次停止与回执字段范围限制由自动化测试覆盖。*

- **与公网演示的区别**：[网关在线模拟调试台](https://tiny-llm-gateway.onrender.com/)只返回固定文本，不能代替 JobLens 的结构化岗位解析；本地联调通过回环地址和 `purpose=joblens` 专用单次会话（`max_attempts=1`、额度耗尽拒绝）完成。
- **批量与详情一致**：同时开启 `JOBLENS_LOCAL_PRODUCT=1` 与 `--local-requirement-gateway` 时，`/jobs` 列表批量提取与 `/jobs/[id]` 详情提取均走服务端本地网关预览授权，不向前端暴露网关地址或密钥；其余分析阶段及关闭开关时保持原自备密钥流程。
- **停止与错误提示**：批量执行遇 `401 / 402 / 403 / 429`、`circuit_open` 或普通 `503` 会立即中止后续岗位，绝不自动重试或切备用。仅在可信回执明确 `gatewayAttempts === 0` 时提示未调用模型（其中 `503 circuit_open` 保证未预扣，普通 `503` 提示退款以流水为准），缺失或不可信时提示先核对原回执。
- **复现指南**：见[模拟联调指南](https://github.com/peewee92/tiny-llm-gateway/blob/main/docs/joblens-integration.md)（若本地分支尚未推送，请以本地克隆为准）。

### 找 AI 产品、AI 应用和交付岗

[Chrome 采集插件](apps/collector-extension/README.md)只负责找岗位和整理草稿，不负责推荐。找 AI 产品岗时，选择「AI 产品与 FDE／交付」预设，点「填入本组」，用「AI 产品经理」「智能体产品经理」「大模型产品经理」接住不同命名；也可单独检查前线部署工程师（FDE）与实施交付类岗位。要找研发岗位，另开一轮选「AI 应用与智能体」。已有自定义搜索词不会在升级时被覆盖。

批量采集后，下载「完整报告」JSON，到工作台「我的岗位」导入；看中一条可在独立详情页用「采集当前岗位」快存。[插件安装、配置及导入说明](apps/collector-extension/JOBLENS-INTEGRATION.md)。未知薪资或远程状态不当作已确认，涉及地点、办公方式和待遇时以岗位原文及后续沟通为准。

### 线上账号与模型

[私有工作区（需登录）](https://joblens-agent.vercel.app/)按账号隔离保存资料，使用与本地相同的模型连接与授权流程；目前仅允许已开通的账号登录，开放注册尚待配置与验收。[公开演示](https://joblens-demo-web.vercel.app/sample)仅用合成样例、禁用真实模型与公开 BYOK，与个人数据完全隔离。[配置与验证](docs/implementation/Online-Private-Workspace.md)。

### 当前限制

- AI 给出的简历改写可能包含原经历没有证明的内容，例如把研发描述写成已经上线。复制使用前，请逐条对照真实经历。
- 简历解析可能遗漏项目；面试问题也可能包含未经确认的假设。请在保存资料和使用建议前核对。
- 最近一轮真实岗位匹配有失败后复核保存的情况，不能当作修复后的完整实时匹配验收。线上登录后的完整付费流程尚未重新验收。

以上问题及后续验收步骤详见[发布与后续开发交接](docs/release/STATUS.md)。

## 匹配如何判断

比如，岗位要求至少 3 年 Python 开发经验。你的经历里有 Python 项目，也明确写了总工作年限 8 年，但没有证据说明做 Python 多久。这个项目能说明你用过 Python，却不能证明专项年限达标。JobLens 会把年限标为待核实，而不是算作满足，也不会把没有记录当成经验不足。之后补上并确认相关经历，可以更新分析，旧报告仍可查看。

## 实现与验证

```text
Chrome 采集插件 ── 用户确认导入 ──┐
Next.js 工作台 ──────────────────→ FastAPI 单体／业务工作流 → SQLite
                                      ├─ LangGraph 编排排序
                                      └─ 模型调用（按任务单独授权）
```

匹配、差距和准备共用结构化岗位要求；LangGraph 负责排序编排，人工确认、恢复和持久状态由应用层实现。MCP 使用官方 Python SDK，通过 STDIO 复用只读工具，不另写一套推荐逻辑。[一页架构](docs/architecture/PUBLIC-PROJECT-EVIDENCE.md)

| 想复核 | 证据 |
| --- | --- |
| 三个岗位如何走到行动 | [浏览器回归](services/backend/browser_tests/test_product_demo_browser.py)、[三个岗位联合测试](services/backend/tests/test_three_job_journey.py) |
| 缺少专项年限时如何避免误判 | [专项年限与语义匹配回归](services/backend/tests/test_authorized_semantic_call.py) |
| 行动为什么不会自动成为经历 | [事实确认与更新原范围](services/backend/tests/test_action_feedback_journey.py) |
| 怎么控制授权、恢复与重放 | [模型授权与语义边界](services/backend/tests/test_authorized_semantic_call.py)、[持久运行测试](services/backend/tests/test_career_agent_primary_store.py) |
| MCP 是否复用同一套业务 | [协议测试](services/backend/tests/test_mcp_server_protocol.py) |

复跑核心后端测试（不请求付费模型）：

```bash
(cd services/backend && uv run --locked pytest -q tests/test_product_demo.py tests/test_three_job_journey.py tests/test_action_feedback_journey.py)
```

## 当前验证到哪里

| 验证层次 | 去哪里看 | 不能据此推断 |
| --- | --- | --- |
| 合成产品流程 | [公开发布与录屏](https://github.com/peewee92/JobLens-Agent/releases/tag/v0.1.0-public-preview.2)、[本地浏览器测试](services/backend/browser_tests/test_product_demo_browser.py) | 真实岗位的模型准确率，或公开体验已部署本地分支的全部功能 |
| 真实模型小样本与本地联调 | [联调记录](docs/implementation/P1-local-product-acceptance.md)、[小样本结果](docs/release/REAL-MODEL-RESULTS.md) | 普遍准确率、生产稳定性或求职成功率 |
| 首次使用与公开部署 | [用户试用和质量验证方案](docs/release/QUALITY-AND-USER-STUDY.md)、[部署与回滚](docs/release/DEPLOY.md)、[分支 CI](https://github.com/peewee92/JobLens-Agent/actions/workflows/ci.yml) | 已完成独立用户试用、不同网络的验收，或每次部署结果与源码分支一致 |

## 项目演进

这些里程碑记录功能与发布的变化；V3 代码已合入默认分支。插件的版本明细见[采集插件变更日志](apps/collector-extension/CHANGELOG.md)，尚未完成的方向见[路线图](docs/roadmap/ROADMAP.md)。

- **2026-12-15 · V3 个人求职工作台上线**：支持使用自己的模型解析简历、分析已确认的岗位要求，并生成岗位准备材料；当前线上仅限已开通账号。[发布与已知问题](docs/release/STATUS.md)
- **2026-12-02 · 投递前核对岗位信息**：在本地正式工作台，可以记录招聘状态、签约主体和远程办公安排的核对结果，证据不足的事项保留为待核实。[查看变更](https://github.com/peewee92/JobLens-Agent/commit/99f49db5f1377135e8954f1504d18bbff26ac542)
- **2026-11-23 至 11-24 · 匹配更谨慎，单个岗位可快存**：把经验门槛与现有证据分开判断；在浏览器里核对当前岗位后，可直接保存到本地工作台。[查看变更](https://github.com/peewee92/JobLens-Agent/compare/b8f5271a5f26eb3ab8bfc141ce299374c5ee10a9...af17e70ab22014cd1b4bc3113583d6c3b1237e98)
- **2026-11-18 · 本地正式工作台**：可以用自己的资料从空库开始，重启后继续使用已有记录，不必依赖合成样本。[查看变更](https://github.com/peewee92/JobLens-Agent/commit/e99c46a0bc5a136c3ea76ed19c3f00c95ba03b8e)
- **2026-11-02 · 公开体验预览 `v0.1.0-public-preview.2`**：无需登录即可比较合成岗位，确认目标并开始准备行动。[发布记录](https://github.com/peewee92/JobLens-Agent/releases/tag/v0.1.0-public-preview.2)
- **2026 年 8–9 月 · 从导入岗位到准备行动**：从统一导入、查看岗位，发展到用已确认的经历比较岗位，并在工作区保存材料、跟踪行动。[早期流程归档](docs/architecture/PROJECT-REFERENCE-ARCHIVE.md#product-workflow)

## 继续阅读

- [网页开发](apps/web/README.md) · [后端开发与旧库迁移](services/backend/README.md) · [跨端契约](packages/contracts/README.md) · [采集插件](apps/collector-extension/README.md)
- [路线图](docs/roadmap/ROADMAP.md) · [发布与验证记录](docs/release/STATUS.md) · [私有工作台与 PostgreSQL](docs/implementation/Online-Private-Workspace.md) · [技术参考与 MCP 接入](docs/architecture/PROJECT-REFERENCE-ARCHIVE.md#local-mcp-server-vnext-13-transport-proof)
- [项目协作规则](AGENTS.md) · [AI 辅助交付指南](.agents/skills/joblens-delivery-slice/SKILL.md)

许可证：[MIT](LICENSE)
