# agent-beat 0.3.0：DSH 一键安装、原生工具与可见决策树

2026-12-15。运行环境 DSH 0.3.0-rc.2 / desktop profile；模型仍是隔离/单元验证，真实账号与真人体验没有宣称通过。

## 审查发现

0.2.0 的 DSH bundle 只注册写入门禁、锚点和 `/agent-beat branch` 命令。`beat_*` 决策工具仍只能通过单独配置的 MCP server 提供，Skill 需要手工复制到 `<project>/.dsh/skills/agent-beat/SKILL.md`；因此“告诉 DSH 安装 agent-beat 后即可使用”没有达成。自动模式与决策树的真实数据已经在 core/CLI/本地实时面板中，但 DSH 内没有入口查看它们，也没有原生决策工具可供模型使用。

同时，原始交接入口 [DSH-handoff-2026-12-14.md](DSH-handoff-2026-12-14.md) 与 [04-acceptance.md](../handoff/dsh/04-acceptance.md) 引用的 `handoff/dsh/05-roadmap.md` 在工作区中不存在。当前 0.3.0 路线以 [development-plan.md](development-plan.md)、本报告及实际发布记录为准，不虚构缺失的原始文件。

## 0.3.0 设计

1. **工具目录复用**：`src/mcp/service.js` 导出 `toolCatalog()` 与 `invokeTool()`。前者把同一套严格 Zod 输入转换为 JSON Schema，后者走原 MCP handler 与输入解析，不在 DSH 层复制策略。
2. **DSH 原生工具**：`src/hosts/dsh/tools.js` 生成十个 `beat_*` DSH 工具定义；每次执行从当前 session 工作目录自动发现项目，`bindProject` 重新校验项目身份，沿用同一套安全边界。工具不接受 `root` 参数；未初始化时返回明确 `agent-beat init` 提示。
3. **Skill 随 bundle 自动注册**：`apply()` 通过 `ctx.skills.register` 注册随包的 `skills/agent-beat/SKILL.md`（source `bundled`）；项目自带同名 Skill 仍按 DSH 的优先级规则优先。
4. **可见决策树/自动模式**：新增 `/agent-beat tree [scopeId]` 只读命令，按 `forkedFrom` 展示决策树、当前实际选择与来源，并显示当前 scope 的自动授权状态（开启、剩余次数、到期时间，或未开启及最近授权状态）。
5. **安装路径**：用 DSH Plugin Manager 安装一次 bundle 即获得写门禁、十个原生 `beat_*` 工具、Skill 和命令。原 MCP stdio 服务保留为兼容路径，不再需要逐项目配置后才能使用基本决策流程。

## 验证

- 新增 `test/dsh-native-tools.test.js`：十个工具与 MCP 目录同名、schema 为对象、在临时已初始化会话根中执行 `beat_status` 成功、未初始化项目 fail closed、Skill 注册名/正文/source 正确。
- 新增 `test/dsh-tree-command.test.js`：`/agent-beat tree` 输出决策 ID/标题；未授权时显示未开启；`authorizeAuto` 后显示开启与剩余 5 次。
- DSH 实际重新加载（`plugin_manager set_plugin include:agent-beat enabled:true`）：`application: applied`、`warnings: []`；本会话工具列表随后出现 `beat_artifact/beat_compile/beat_decide/beat_gate/beat_list/beat_next/beat_plan/beat_revert/beat_status/beat_verify` 十个原生工具，Skill 目录出现 `agent-beat`，无需配置 MCP 行或复制 Skill。
- 全量：`npm test` **274/274**、`npm run check` **150 JS**、`npm pack --dry-run` **120 文件**、`verify:package` ok、`git diff --check` 通过。

## 边界

- 自动授权仍只能从独立本地终端或已认证本地实时面板授予；模型工具不能授权，DSH `/agent-beat tree` 只读显示。它没有把新的可信人机确认通道塞进 DSH 聊天输入。
- 原生工具只在已初始化 `.agent-beat/ledger.json` 的项目中工作；未初始化时明确拒绝并提示 `agent-beat init`，不会替换外部目录或自动初始化。
- 本次真实 DSH 进程只验证 bundle 重载、工具注册与 Skill 目录；工具行为由临时项目单元测试验证。真实模型/真人体验仍不属于本次已验证范围。
- 旧 MCP 配置如仍存在，其工具名经 DSH 命名空间为 `mcp__agentbeat__beat_*`，与原生 `beat_*` 不冲突；可在后续迁移期保留。

## 发布

- 提交 `4f2a0c0 release: v0.3.0`，tag `v0.3.0`，GitHub release 与 npm `latest` 均为 0.3.0。
