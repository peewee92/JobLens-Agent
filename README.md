# JobLens Agent

**收藏了一批岗位之后，哪些值得先投？还缺什么证据？下一步准备什么？**

JobLens 是一个求职工作台。它把岗位要求和已确认的经历放在一起，帮你比较不同岗位，看看哪些要求有依据、哪些还要核实、哪些存在明确冲突。选定目标后，可以把下一步拆成准备任务，保存材料、记录进度；补充新事实后，再更新原来的分析。它不把匹配分数当成录用概率，也不替你投递或联系招聘方。

[![CI](https://github.com/peewee92/JobLens-Agent/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/peewee92/JobLens-Agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**[在线体验](https://joblens-agent.vercel.app/)** · [本地启动](#本地启动) · [项目演进](#项目演进)

[历史操作录屏](https://github.com/peewee92/JobLens-Agent/releases/download/v0.1.0-public-preview.2/joblens-public-demo.mp4)（[2026-11-02 发布](https://github.com/peewee92/JobLens-Agent/releases/tag/v0.1.0-public-preview.2) · 网页版本 `0.1.0-public-preview.2+69c9a4f` · 约 39 秒）

## 选一种方式开始

| 我想…… | 从这里开始 | 数据和模型 |
| --- | --- | --- |
| 不安装，先看产品如何工作 | 打开[公开体验](https://joblens-agent.vercel.app/)，点击「开始样本体验」，比较三条合成岗位 | 不登录、不上传简历、不调用在线模型；进度保存在服务端临时会话 |
| 在自己电脑上演示或看源码 | [本地离线演示](#本地启动)，运行 `python3 scripts/demo.py` | 独立样本库，不读个人数据库，不调用在线模型 |
| 用自己的经历和岗位找工作 | [本地正式使用](#用自己的资料和岗位)，运行 `python3 scripts/local.py` | 独立持久库，不加载样本。默认不调用在线模型，配置后仍需明确确认 |

![公开样本工作区：记录准备行动](docs/assets/public-demo-live-workspace.png)

*截图来自录屏对应的公开预览版 `0.1.0-public-preview.2+69c9a4f`，使用合成数据；界面可能与当前版本不同。*

公开体验的后端闲置后可能需要唤醒；若提示「请稍后重试」，等按钮恢复后手动再点一次。允许本站 Cookie，并用同一个浏览器继续；会话过期（闲置 30 分钟或最长 2 小时）或后端重启后，不能找回原进度。若入口仍不可用，可看上方的历史录屏或用本地离线演示。**不要把公开体验当作长期保存简历的账户。**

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

### 三分钟可以看到什么

1. 从首页选择并比较三个岗位。样本中，Python 后端岗有证据支持，TypeScript 岗证据不足，要求至少 5 年经验的岗位与已确认的 2 年总工作经验冲突。
2. 打开每个岗位的判断依据，确认一个值得准备的目标，将分析和材料保存到工作区。
3. 开始一项准备行动并刷新，确认进度仍在。想继续验证：提交一条支持 Docker 要求的**合成事实**，人工确认后更新原目标；可对照新旧报告，覆盖变好不代表名次一定上升。

## 用自己的资料和岗位

1. **确认背景与意向。** 在「我的背景」填写真实经历、求职方向和筛选条件。建议从两三段经历开始：做了什么、自己负责什么、结果和时间有没有依据。不知道就留空。
2. **添加少量岗位。** 先选 3–5 条，在「添加岗位」粘贴岗位描述（JD）或导入插件的「完整报告」JSON。也可用[本地岗位链接预览](docs/product/P1-url-job-capture-slice-spec.md#4-本地运行)，核对后再保存；遇登录或验证时用手动粘贴或插件快存。公开演示不开放链接抓取。
3. **核对要求和匹配。** 在岗位详情核对要求，打开匹配依据。候选证据不等于满足：有项目经历，不代表专项年限已足；没有记录，不等于你没有能力。
4. **确定优先顺序。** 在「优先投递」先看「优先投入」，再看「挑战／待核实」。「证据不足」和「暂不建议」保留原因，不计入推荐候选。本地当前界面按每批最多 50 个岗位查看，不只显示前三；每轮最多确认 5 个进入准备，这不是推荐清单的数量上限。
5. **开始行动。** 在「我的准备」打开已选岗的工作区，记录准备和投递状态。完成行动不会自动写成履历；有真实新成果时，另行提交、确认，再更新原分析，旧报告仍可查看。

**需要模型时：**本地正式版可加 `--model-config /绝对路径/私有模型配置.env`。文本型 PDF／DOCX 先在本机读取文字（不含扫描件识别）；简历草稿、岗位提取与必要的语义匹配会说明发送范围并分别确认。模型结果须再核对，不会自动成为职业事实。排序、差距和准备不新增模型调用；结果不明或失败也不会自动付费重试。真实资料和密钥不要提交到仓库。[模型配置项](services/backend/README.md#configuration)。

**报告缺失或过期时：**选回原岗位，使用「按当前事实分析这批岗位」，先看预检，再明确启动。每次最多新增分析 5 个；仍可用的岗位要求可复用，历史报告保留。缺少必要输入时不会伪造结果，也不会静默调用模型。

### 找 AI 产品、AI 应用和交付岗

[Chrome 采集插件](apps/collector-extension/README.md)只负责找岗位和整理草稿，不负责推荐。找 AI 产品岗时，选择「AI 产品与 FDE／交付」预设，点「填入本组」，用「AI 产品经理」「智能体产品经理」「大模型产品经理」接住不同命名；也可单独检查前线部署工程师（FDE）与实施交付类岗位。要找研发岗位，另开一轮选「AI 应用与智能体」。已有自定义搜索词不会在升级时被覆盖。

批量采集后，下载「完整报告」JSON，到本地工作台「添加岗位」导入；看中一条可在独立详情页用「采集当前岗位」快存。[插件安装、配置及导入说明](apps/collector-extension/JOBLENS-INTEGRATION.md)。未知薪资或远程状态不当作已确认，涉及地点、办公方式和待遇时以岗位原文及后续沟通为准。

### 线上自带模型

公开环境的[模型设置](https://joblens-agent.vercel.app/connect)是独立的可选入口，是否开放由服务端配置决定。使用你自己的模型账户计费，密钥不长期保存，也不使用开发者密钥兜底。它不改变公开样本的零模型模式，也不是私有工作台。想用自己的简历并长期保存进度，优先走本地正式版。[连接模式与限制](docs/release/BYOK-ACCEPTANCE.md)。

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

这些里程碑记录已合入主线的功能变化，不代表都已上线；公开发布单独标注。插件的版本明细见[采集插件变更日志](apps/collector-extension/CHANGELOG.md)，尚未完成的方向见[路线图](docs/roadmap/ROADMAP.md)。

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
