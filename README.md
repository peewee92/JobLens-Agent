# JobLens Agent

**把真实职业经历和真实岗位放在一起，帮你决定先投入哪里，以及下一步准备什么。**

JobLens 不用一个“匹配概率”替你做决定。它区分已有证据、关键未知、准备差距和明确硬冲突；证据不足不会冒充满足，没有可靠建议也不会硬凑 Top 3。

[![CI](https://github.com/peewee92/JobLens-Agent/actions/workflows/ci.yml/badge.svg)](https://github.com/peewee92/JobLens-Agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

**[在线体验：三个岗位，先准备哪个？](https://joblens-agent.vercel.app/)** · [操作录屏与预发布版本](https://github.com/peewee92/JobLens-Agent/releases/tag/v0.1.0-public-preview.2)

![线上合成演示：开始行动并刷新后仍保留进度](docs/assets/public-demo-live-workspace.png)

*实际运行截图，使用公开合成样本；不是生成的界面设计图或真实求职结论。*

## 线上访问与故障排查

**公开体验：[https://joblens-agent.vercel.app/](https://joblens-agent.vercel.app/)**。无需登录，也不需要上传简历、配置模型或付费。首次访问可以直接切换「首页／我的背景／我的岗位／我的准备」查看各页概览，点击「开始样本体验」或各页的样本按钮后，可用三条合成岗位完成**比较 → 确认目标 → 建立准备工作区 → 开始行动**。

页面由 Vercel 提供，演示后端运行在 Render 免费实例。每位访客使用独立的临时会话。允许本站 Cookie 并在同一浏览器内操作，刷新通常保留进度；**闲置 30 分钟、会话满 2 小时或后端休眠、重启后，进度可能重置**。这不是可长期保存简历的云端账户版；用真实资料并长期保留，请走下方的本地正式版。

| 遇到的情况 | 可以怎么做 |
| --- | --- |
| 页面能打开，但点击开始后提示服务正在唤醒或暂时不可用 | 免费后端闲置后会休眠。等待约 1 分钟，再手动点一次；不要连续点击。如果仍无法开始，可运行下方的本地离线演示。 |
| 页面提示会话已结束，或原来的工作区打不开 | 在当前页面重新打开样本，或回到[公开体验入口](https://joblens-agent.vercel.app/)重新开始。换浏览器或无痕窗口不会沿用原会话，已过期记录不会恢复。 |
| 页面本身打不开、要求登录 Vercel，或停在浏览器网络错误页 | 先确认使用上面的公开网址，而非部署预览链接。国内不同网络的访问情况可能不同，尚未完成多网络验收；也可以看[操作录屏](https://github.com/peewee92/JobLens-Agent/releases/tag/v0.1.0-public-preview.2)或使用本地离线演示。 |

- [部署与回滚步骤](docs/release/DEPLOY.md)：Vercel 网页、Render 后端和独立临时会话。
- [真实模型与用户验收](docs/release/QUALITY-AND-USER-STUDY.md)：合成演示不是实时模型效果验证。另见[真实模型小样本结果](docs/release/REAL-MODEL-RESULTS.md)。
- [一页架构与 Agent 边界](docs/architecture/PUBLIC-PROJECT-EVIDENCE.md) · [交付与验证记录](docs/release/STATUS.md)。
- [云端个人工作台与 PostgreSQL 迁移](docs/implementation/Online-Private-Workspace.md)：独立私有工作台边界、PostgreSQL 迁移与双账号验证。

## 本地正式使用：从自己的资料开始

安装依赖后，一条命令启动前后端（新建独立空库，不加载样本，不读取旧库）：

```bash
(cd services/backend && uv sync)
(cd apps/web && pnpm install --frozen-lockfile)
python3 scripts/local.py --backend-port 8102 --web-port 3102
```

按终端显示的网址访问。默认关闭模型，可先手动填写职业背景。要使用已经配置的模型，显式添加 `--model-config /绝对路径/私有模型配置.env`；不要把密钥写进命令、前端或提交记录。

- 在「添加岗位」可从一个公开岗位链接抓取预览；草稿不会自动保存。静态网页不需要浏览器依赖；需要 JavaScript 的页面可按[岗位链接抓取说明](docs/product/P1-url-job-capture-slice-spec.md#4-本地运行)启用本机 Chromium。遇登录或验证时请改用插件或人工粘贴；此入口不在云端开放。
- 默认数据保存在 `data/local/personal`；重启同一目录保留资料、岗位和行动。可用 `--directory /绝对路径/新的空目录` 做独立验收；不会清空或迁移旧数据库。
- 简历 PDF/DOCX 先在本机读取文字，再展示本次模型、发送范围和输出上限。明确确认才联网，返回待核对草稿，不自动存为事实。模型请求失败或结果未知不会自动付费重试。
- 岗位提取、必要的经历语义匹配也逐次确认；排序、差距与准备不新增模型调用。已人工核对的岗位可直接做个人能力规划，不必先替维护者做模型质量审核。
- 页面“本地正式使用”表示真实录入和持久化；下方“离线演示”使用固定样本规则，二者不是同一验收。
- 添加 `--production` 可先构建再启动稳定网页，不显示开发工具。端口占用时换两个空闲端口；脚本不会停止其他项目。只绑定本机，不改变原项目数据。

[本轮真实模型与屏幕操作验收](docs/implementation/P1-local-product-acceptance.md)。

## 先体验：本地零模型演示

需要 Python 3.12+、uv、Node.js 20.9+ 和 pnpm 10.33.2。首次在仓库根目录安装依赖，再启动：

```bash
(cd services/backend && uv sync)
(cd apps/web && pnpm install --frozen-lockfile)
python3 scripts/demo.py
```

以后只需最后一条命令。打开终端显示的网址，默认是 `http://127.0.0.1:3100`。

- 自动建立独立演示库，准备合成资料与三个样本岗位，启动前后端。
- 不读取你的真实数据库，子进程密钥置空，在线模型和备用模型均禁用。
- 只监听本机，不需要登录；这是本地单用户作品，不是公开部署的多用户服务。
- 不自动投递，不发送招聘消息。预置样本不代表真实模型质量。

### 三分钟可以看到什么

1. **比较岗位**：首页 → 选择岗位 → 检查所选岗位 → 运行分析。Python 岗位有证据支持；TypeScript 岗位证据不足；至少 5 年经验的岗位与样本资料的 2 年经验明确冲突。
2. **看依据并确认目标**：打开各岗位的证据与未知，确认值得投入的目标；最多建议 3 个、人工最多确认 5 个，允许没有推荐。
3. **开始准备**：打开保存的分析与材料 → 开始执行 → 进入岗位工作区 → 开始一项行动。刷新后，材料和行动进度仍保留。

想看反馈闭环：完成“围绕岗位要求准备真实经历说明”行动，提交支持 Docker 要求的**合成成果**并人工确认，再更新原目标。可以看到证据覆盖改善但名次不变；旧分析仍可打开。不要为了演示把虚构成果当成真实职业事实。

想看故障恢复：在目标待确认时 `Ctrl+C` 停止服务，用终端打印的恢复命令启动同一目录，重新打开原运行继续。刷新只查看状态，不自动重算。

### 启动、恢复与常见问题

| 情况 | 怎么做 |
| --- | --- |
| 从空白流程开始 | `python3 scripts/demo.py --empty`；仍是离线演示环境，不是任意真实 JD 的完整提取器 |
| 端口被占用 | 添加 `--backend-port 8101 --web-port 3101`，打开终端打印的新网址；脚本不会停止其他服务 |
| 退出后恢复 | 使用终端打印的原目录恢复命令；退出保留数据，再次不带目录启动会创建新演示 |
| 未完成初始化或未知非空目录 | 保留原目录，不要清理真实记录；不指定 `--directory` 可创建新的演示 |
| 依赖缺失 | 按命令提示完成首次安装；脚本不会代替你安装依赖 |

## 用自己的资料和岗位

**演示与真实使用分开。** 演示目录的数据可保留，但它使用离线样本提取，不应拿来证明真实岗位已完整解析。

真实使用优先用上面的 `scripts/local.py`，也可按[后端说明](services/backend/README.md)和[网页说明](apps/web/README.md)分别启动。默认模型禁用；无配置或未授权时，界面应明确阻断，不伪报成功。新岗位提取和必要的语义匹配需要逐次授权；排序、差距、准备及人工确认不新增模型调用。

**匹配全部为 0 时：**新版报告会分别展示已有支持、部分支持、证据未覆盖、待核实和明确硬冲突。检索规则更新后，旧报告仍保留，但需在岗位详情显式重新生成匹配；仍有效的岗位要求不必再次提取。候选经历不等于满足要求，授权后才进行必要的语义判断。见[本轮修复与验证记录](docs/implementation/Evidence-Recall-v2-Delivery.md)。

已有数据库先按[副本迁移步骤](services/backend/README.md#先检查就绪再验证副本)验证，不要直接升级唯一原库。迁移成功只说明数据可读，不代表旧分析仍然有效。

真实主流程：

```text
确认职业资料与求职意向 → 粘贴 JD 或导入采集岗位 → 核对岗位要求
→ 查看匹配依据、未知与冲突 → 比较岗位并确认目标
→ 保存准备材料 → 一键创建工作区与行动
→ 人工记录结果／提交新事实 → 确认事实后更新原范围，保留历史
```

- **报告缺失或过期**：选择原岗位并检查 → “按当前事实分析这批岗位” → 先预检，再明确启动。一次最多选择 50 个岗位，每次最多新增分析 5 个，单个失败保留其他成功结果。
- **证据不足**：核对要求与现有事实，允许查看准备方向；没有技能记录不等于不会，没有学历证据不等于学历不达标。
- **只有挑战岗位**：明确展示关键未知，不包装成高度匹配。明确硬冲突必须引用已确认事实／偏好和岗位条件。
- **行动完成**：只改变行动状态，不自动升级能力。新经历或成果必须另行确认；更新后排名不一定上升。

职业资料、简历、数据库、原始私有数据和密钥留在本地，不提交到公开仓库。真实数据截图和演示视频也应先脱敏。

## 当前验证到哪里

| 范围 | 已有证据 | 不能据此声称 |
| --- | --- | --- |
| 合成主流程 | 空库连续浏览器流程：手工资料与三个岗位、要求核对、三种结论、重启恢复、行动、事实确认及再次分析 | 非开发者已从头完成全流程，或真实模型效果已达标 |
| 真实历史数据 | 独立副本迁移与只读接口检查；三个历史岗位的零模型重算、确认及工作区页面路径 | 新真实 JD 提取或当前模型质量已验收 |
| 恢复与数据保护 | 并发确认、相同请求重放、事务失败回滚；演示进程重启和页面刷新验证 | 外部模型调用绝对不会重复或永不失败 |
| 对外展示 | 本地单命令演示；已录制约三分钟连续合成数据演示，见下方文件 | 已完成真实用户试用、真实模型质量验收或生产部署 |

**演示文件：**连续操作视频（179.8 秒，无配音，合成数据；尚未公开发布，因此暂不提供下载链接）。已检查画面、时长及编码；只有空间裁剪和转码，没有时间剪辑。文件保存在本地工作区，尚未上传或发布。

**最新进展（2026-11-23）：**火山方舟豆包 Seed 2.0 Lite 已通过本地小样本联调。用独立空库验证了合成简历草稿、两条公开岗位提取与核对；其中一条完成语义匹配并保存了有证据链接的报告。实际调用 5 次（含一次连通性验证），按标准价估算约 ¥0.032，实际账单未核对。见[本轮联调证据](docs/release/QUALITY-AND-USER-STUDY.md#2026-11-23-火山方舟联调)及[历史五岗位提取结果](docs/release/REAL-MODEL-RESULTS.md)。

**仍待完成：**非开发者独立试用，以及覆盖明确年限硬冲突等场景的独立标注质量评估。这轮结果仅验证上述样本与接口，不代表普遍准确率、生产部署或远端 CI 已通过。此前 HTTP 402、400 均属于各自的失败历史，不计为成功。最新顺序与逐轮证据见[路线图顶部](docs/roadmap/ROADMAP.md)。

<details>
<summary>给试用者的任务卡与三分钟录制顺序</summary>

由维护者启动上面的合成演示，把浏览器交给不熟悉项目的人；不先解释操作，不要求输入私人资料。

- **先看 90 秒**：用自己的话说出它解决什么问题、不会替你做什么、现在该点哪里。答不出就记录原话，不当场教答案。
- **完成一个任务**：找出最值得先投入的样本岗位，解释另两个为什么暂不优先；确认目标，进入工作区并开始一项行动，再刷新。
- **只记录事实**：卡住的页面／按钮、预期发生什么、实际发生什么、是否需要维护者帮助。不要只记录“感觉不错”。
- **录制顺序**：0:00–0:20 说明合成数据与产品问题；0:20–1:20 比较支持、未知与硬冲突；1:20–2:20 确认目标并保存材料、建立工作区；2:20–3:00 开始行动并刷新，展示进度保留。遇到错误保留在录像中，不剪掉。

独立用户试用仍待执行，上方视频是维护者操作记录，不是用户试用通过记录。三分钟视频只演示核心决策与行动，不声称涵盖从空库输入、事实反馈、模型质量或所有故障恢复。试用反馈回来后，只优先修阻止任务完成、误解结论或丢失状态的问题；没有实际卡点不新增功能。

</details>

## 架构与工程证据

```text
网页工作台 / 辅助自然语言
          ↓
FastAPI 单体应用服务 → 已有提取、匹配、差距与准备工作流
          ↓
LangGraph 排序编排 + 应用层持久运行、人工确认和恢复
          ↓
SQLite：版本化事实、匹配报告、保存分析、工作区与行动
```

- **证据优先**：匹配、差距和准备共用结构化岗位要求，不能重新读 JD 随意编造事实；数值分数不是概率。
- **有意保留混合架构**：使用真实 LangGraph `StateGraph` 排序；人工确认、恢复和检查点由应用层实现。没有把原生 `interrupt()` / `Command(resume=...)` 当成已使用能力。
- **短事务与副作用分开**：固定事实版本，调用模型时不持有数据库事务；保存结果和完成状态原子提交，调用尝试与不确定结果单独记录。
- **协议不重写业务**：MCP 使用官方 Python SDK，通过 STDIO 暴露已有只读工具；不另建编排或写入路径。自由对话与工具循环不是主产品操作的必经入口。
- **简单部署边界**：本地单用户、一个后端进程、SQLite；不为展示增加微服务、多 Agent、任务队列或自动投递。

从这些可运行证据开始，而不是先读历史文档：

| 想追问什么 | 直接看哪里 |
| --- | --- |
| 三个岗位如何走到行动 | [联合路径测试](services/backend/tests/test_three_job_journey.py) |
| 缺失／过期报告如何安全重算 | [初次范围运行](services/backend/tests/test_initial_scope_run.py)、[网页请求重放](apps/web/tests/initial-scope-command.test.ts) |
| 行动为什么不能自动成为经历 | [事实反馈联合路径](services/backend/tests/test_action_feedback_journey.py) |
| 并发、重启和保存失败 | [持久运行测试](services/backend/tests/test_career_agent_primary_store.py) |
| 模型授权、超时与未知结果 | [语义调用边界](services/backend/app/application/semantic_match)、[岗位要求工作流](services/backend/app/application/job_requirements) |
| 演示是否真的隔离原库 | [启动脚本](scripts/demo.py)、[隔离演示测试](services/backend/tests/test_product_demo.py) |
| MCP 是协议还是第二套业务 | [协议测试](services/backend/tests/test_mcp_server_protocol.py) |

本地验证示例（只用测试隔离数据，不调用收费模型）：

```bash
(cd services/backend && .venv/bin/python -m pytest tests/test_product_demo.py tests/test_three_job_journey.py tests/test_action_feedback_journey.py -q)
(cd apps/web && pnpm test && pnpm typecheck && pnpm build)
```

## AI-Assisted Engineering Workflow

**Contract-First 5-Stage Loop**：用可运行的验货规则（Harness）约束编码 Agent，不以「代码已写好」代替交付证据。完整规则见 [AGENTS.md](AGENTS.md) 和[切片执行指南](.agents/skills/joblens-delivery-slice/SKILL.md)。

```mermaid
flowchart TD
    P["Plan · 冻结范围"] --> C["Contract · 核对契约"]
    C --> E["Execute · 最小切片"]
    E --> V["Verify · 自动化验货"]
    V -->|通过| A["Audit · 如实汇报"]
    V -->|失败，尚未到止损线| E
    V -->|同一门禁修复两轮仍失败| H["停手，交人工决定"]
    H -->|如实报告阻塞| A
    A -->|下一个切片| P
```

| 阶段 | 核心规矩 |
| --- | --- |
| Plan | 改动超过 2 个文件，先用 3 行冻结：目标行为、明确不做、具体验货命令。 |
| Contract | 跨前后端或 MCP 字段变更，先改 `packages/contracts/schemas/` 和 `packages/contracts/examples/`，再改实现。 |
| Execute | 只做一个可验证切片；同一工作区不多写，跨目录互斥，共享契约、锁文件和迁移链串行。能复用或删减就不加抽象，不加无需求的平台护栏。 |
| Verify | 按影响范围实际跑测试、类型检查或构建及 `git diff --check`；模型链路有基础测试或评估。同一门禁修复两轮仍失败就停，提交根因、已排除假设和两个备选方案。 |
| Audit | 四段交代：已实现、复杂度审计（净增删及新增项）、本轮通过（命令和数量）、未核实／风险点。不把未运行或历史结果算作本轮通过。 |

## 目录与深入阅读

- `apps/web`：任务工作台；`apps/collector-extension`：只采集岗位。
- `services/backend`：应用服务、业务工作流、Agent 运行及持久化。
- `packages/contracts`：共享契约；`docs`：产品、实现与历史决策。
- [当前路线与验证边界](docs/roadmap/ROADMAP.md) · [后端启动与数据库迁移](services/backend/README.md) · [网页启动](apps/web/README.md)
- [MCP 接入说明](docs/architecture/PROJECT-REFERENCE-ARCHIVE.md#local-mcp-server-vnext-13-transport-proof) · [面试练习](docs/interview-labs.md) · [原 README 完整技术参考归档](docs/architecture/PROJECT-REFERENCE-ARCHIVE.md)

## License

[MIT](LICENSE)

### 使用自己的模型

公开入口的“连接我的模型”支持临时会话级 API Key、服务地址、模型名称和任务模型覆盖。用户使用自己的模型账户计费；密钥不长期保存，不使用开发者密钥兜底。真实主线只接收文本，背景建议须人工确认，岗位提取和语义匹配分别授权。样本体验仍无需配置且不调用模型。

连接入口：[模型设置](https://joblens-agent.vercel.app/connect)。功能是否开放由服务端开关控制；部署与限制见 [部署说明](docs/release/DEPLOY.md)。自然语言 Agent 不属于本次新增能力。
