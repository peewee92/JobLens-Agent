# AGENTS.md — JobLens-Agent 全局协作规范

> 目标：高吞吐交付最小垂直切片，严控过度设计，所有结论必须由自动化验货支撑。
> 切片执行步骤见 `.agents/skills/joblens-delivery-slice/SKILL.md`；跨端数据契约以 `packages/contracts/` 为唯一事实源。

---

## 1. 产品事实与架构红线（不可违背）

- **目录边界（Polyglot Monorepo）**：
  - `services/backend/app`：FastAPI 单体（本地默认 SQLite，云端私有工作台用 PostgreSQL），分层为 `api / domain / application / repositories / llm / workflows / agent / evals / tracing / mcp`。
  - `apps/web`：Next.js 工作台。
  - `apps/collector-extension`：仅负责采集，不承载推荐与匹配逻辑。
  - `packages/contracts`：前后端与 MCP 共享的 JSON Schema 契约与示例。
- **严禁捏造职业事实**：所有重要推荐与打分必须可追溯至 Profile Evidence、SearchIntent、`JobRequirement` 或统计事实（`evidenceLinks`）。`JobRequirement` 是 Match / Gap / Prepare 的唯一事实源，禁止在后续阶段重读原始 JD；保留原始岗位数据，派生字段须可复现并带版本标记；Match Score 仅用于内部排序（非概率），必须附带证据与原因。
- **Agent 边界**：Agent 只编排稳定 Workflows，不直接实现业务能力；偏好结构化输出；禁止引入多 Agent 架构、自动投递或自动联系招聘方。
- **公开演示 Fail-Closed**：涉及本地文件、外部网络抓取（如 URL Capture / Playwright）或真实写入的新路由，必须在 `app/demo/public_app.py` 显式禁用（返回 403）。
- **模型零静默与抓取隔离**：未经显式授权禁止触发在线 LLM 调用；确定性采集/提取默认 `providerCalls = 0`。抓取结果只能产出只读草稿，必须经人工确认后走既有写入接口，严禁绕过门禁直接入库。

---

## 2. 防过度设计铁律（Complexity Cap & 减法优先）

1. **复用 / 删减优先于新增**：动代码前先检索现有用例、表和组件。能改旧代码解决的，禁止新建抽象层、Manager、Service 包装类或 Adapter。
2. **禁止为单人场景造平台级护栏**：除非需求明确要求，严禁新增租约表（leases）、灰度评审表（canary）、独立审批状态机、多级发布门禁或新 ADR 文档。
3. **Schema 与文档红线**：
   - 单次切片尽量不改数据库 Schema；若必须新增 Alembic 迁移，Plan 阶段必须说明为何无法复用现有字段。
   - **禁止文档熵增**：不新建过程日志或流水账 Markdown；仅在契约或核心边界变化时更新现有规范或 `README.md`。
4. **净增审计（Subtraction Gate）**：提交前自查是否顺手清理了死代码、废弃分支或临时缓存目录（严禁残留 `.next-demo-*`、`.tsconfig-demo-*`）。

---

## 3. 高吞吐并行工作流（Plan → Execute → Verify）

1. **先 Plan 后动代码（3 行冻结）**：改动超过 2 个文件时，先输出极简计划再执行：
   - **目标行为**（1 句话）
   - **明确不做**（防范围蔓延）
   - **验货命令**（具体到单测 / 契约 / 构建命令）
2. **并行会话与 Worktree 纪律**：
   - 本机最多保留 **2–3 个**活跃 worktree，严禁在同一工作区开多个写者，切片合入 `main` 后立即 `git worktree remove` 清理。
   - 并行 Agent 必须按目录**物理互斥**分工（如会话 A 仅改 `services/backend`，会话 B 仅改 `apps/web`，会话 C 仅改 `apps/collector-extension`）。
   - **禁止并发修改共享枢纽**：`packages/contracts/`、`uv.lock`、`pnpm-lock.yaml` 及 Alembic 迁移链必须在主线串行合入后再分叉并行。
3. **契约先行**：跨前后端或 MCP 的字段改动，先更新 `packages/contracts/schemas/` 与 `examples/`，再改实现。

---

## 4. 自动化验货（Harness）与两轮止损

每次交付前，必须按改动范围实际执行对应验货命令（LLM 链路必须附带基础测试或 Eval 用例）：

- **后端**：`cd services/backend && uv run pytest <相关测试路径>`
- **前端**：`cd apps/web && pnpm test && pnpm typecheck && pnpm build`
- **采集插件**：`node --test apps/collector-extension/tests/*.js`
- **仓库卫生**：`git status -s && git diff --check`

**两轮止损红线**：同一质量门禁或测试连续修复 **2 轮** 仍未通过时，立刻停止盲目打补丁，输出根因定位、已排除假设与 2 个备选方案交由人工拍板。

---

## 5. 交付汇报格式（严禁模糊过关）

任务结束时，必须严格按以下 4 块诚实汇报，禁止把“未运行”或历史结果写成“已通过”：

1. **已实现**：本次改动的真实行为与关键文件路径。
2. **复杂度审计**：`git diff --stat` 摘要（净增/删行数、是否新增文件 / DB 迁移 / 文档）。
3. **本轮通过**：实际执行并通过的具体命令与通过数。
4. **未核实 / 风险点**：未跑到的测试、超时命令（如未跑完 `build`）或待人工确认边界。
