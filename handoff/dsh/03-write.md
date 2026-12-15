# 1C 后半段 · 决策、产物、回退预览与 Skill

先核对[进度表](progress.md)中的 C1–C3。仅在临时项目验证。以下是本轮计划的模型工具边界。对照[核心导出](../../src/core/index.js)复用现有函数，不把导出对象或模块中的所有函数自动注册成工具。

## C4

**提示词**　按一次只问一个问题的规则，完成提案、预留请求、转述草稿。对照 [requests](../../src/core/requests.js)、[delegations](../../src/core/delegations.js)、[自动授权测试](../../test/auto.test.js)和[人工复核测试](../../test/decisions.test.js)。

| 工具 | 核心调用 | 可以做什么 | 不能做什么 |
|---|---|---|---|
| `beat_plan` | `planDecision(root, input)` | 校验证据、选项、目标组、依赖与范围，返回待审或 core 的合法自动结果 | 代用户创建或扩大授权，降低风险，直接写业务文件 |
| `beat_next` | `nextDecision(root, {scopeId, expectedRevision})` | 预留或复用请求。只向待审卡片提供必要问题、候选项、依据和影响 | 把读取当展示，把展示当回答，把超时当认可 |
| `beat_decide` | `decideDecision(root, input)` | 传 `id`、`optionId` 或 `customText`，必要时补 `changes`。保留来源和待确认标记 | 从参数、提示文本或自报身份生成已消费的人工回执 |

- `next` 首次调用可能写请求。重复读取只有在同一内容、同一有效版本且未过期时才复用。禁止把它放进只读轮询。`beat_status` 才适合观察当前状态。
- 同 scope 只允许一个未决问题。版本冲突返回 `REVISION_CONFLICT` 并刷新卡片，不悄悄拿最新版本重放旧选择。`beat_plan` 在合法自动授权下可能立即生效。为可能重试的提案绑定版本或可靠操作回执，断线重试不能二次消费授权。现有产物去重不等于所有工具已有通用去重。
- 人工确认通过独立终端 `decide --id …`，或 1D 后续加入的已认证本地面板（仅已有选项/已保存草稿，带确认短语和当前 revision）；原文与结构差分分开确认。MCP 输入拒绝 `source=author`、`confirmRelayed`、`confirmedBy`、任意伪造身份及未声明字段。任何宿主弹窗未证明由真人操作前都保持待审。不要在服务内读取终端按键或持锁等用户。
- 一份自动授权最长 30 分钟、最多 5 次，先到为止。高风险、越界、非唯一推荐或没有合格依据时不得自动选择。原策略回执保留 `origin=policy`。手动改选后 `HUMAN_OVERRIDE` 应阻止旧授权重新覆盖。

**验收**　对照[预期轨迹](04-acceptance.md#trace)运行到人工确认。增加并发重复、非法身份、超时、取消、自定义草稿、证据过期及自动提案丢失响应后重连测试。必须观察实际账本、事实、授权用量和版本。通过后进入 C5。

## C5

**提示词**　完成产物登记、核验和回退预览。参考 [artifacts](../../src/core/artifacts.js)、[rollback](../../src/core/rollback.js)、[transaction](../../src/core/transaction.js) 和 [ADR 0005](../../docs/adr/0005-recoverable-forks.md)。

| 工具 | 复用入口 | 必须保留的语义 |
|---|---|---|
| `beat_artifact` | `artifactOperation` | 同一 `id + operationId` 先 `prepare` 后 `record`，检查条件仅在写前给出。原始字节只留本地，权限仍由宿主控制 |
| `beat_verify` | `verifyDecision` | 重查原始依据和已登记的当前文件、约定检查。要区分只有证据通过、文件已登记和产物核验成功 |
| `beat_revert` | `previewRevert` | 只给影响预览。可预览 `fork`，只返回必要节点、相对文件、事实和待办变化、版本及计划摘要 |

操作顺序为确认决定 → 保存整组写前快照 → 用同一操作编号与整组路径检查 `gate` → 外部工具按权限修改 → 登记结果 → 核验。`gate` 可重复查询，不执行写入。相同操作编号不得重建基线。`record` 可能保存检查失败的结果，不能把登记成功当作检查通过。无变更时的 `abort` 可保留在 CLI。

禁止暴露 `reviewDecision`、`authorizeAuto`、`reviewRevert`、`recoverProject`、`mutateLedger`、锁管理及任意命令执行。`apply / confirm / force` 等越权字段要显式拒绝。不能把清空日志或重建账本作为恢复策略。旧契约提到的 `beat_init`、`beat_adjust` 属于待定扩展，本轮默认不暴露。若拟扩大权限，先列明真实需求与授权来源。

**验收**　完成[预期轨迹](04-acceptance.md#trace)，确保回退预览多次调用后版本、文件和暂存区不变。用真实子进程覆盖 `ARTIFACT_DRIFT`、`EVIDENCE_STALE`、`CHECK_FAILED`、缺基线、未知内容隔离、错误项目与重放。实际回退只在隔离 CLI 或测试专用通道完成。通过后进入 C6。

## C6

**提示词**　编写 `skills/agent-beat/SKILL.md`，用任务场景告诉助手何时查状态、何时提案、如何等待、如何复核和生成新对话续做说明。附启动与排障示例。Skill 只教助手遵守流程，不能提高服务权限。

1. 用已测试的工具名和输入写一个可跑的正例及拒绝后的处理。遇到待审、冲突、缺快照、隔离、用户改选分别说明下一步。没有强制拦截时如实标为流程约束。
2. 更新 `package.json` 的服务入口和 `files`。旧清单不包含 `skills`。保留 CLI、离线页面和示例。对照 `npm pack --dry-run --ignore-scripts --json` 核对新增入口、Skill、运行依赖声明以及测试和私有数据的排除。
3. 在隔离目录试装本地包，使用实际打包入口连接官方客户端。不要全局安装或覆盖日常宿主配置。试装受阻时分别列出已验证的文件和未验证的运行行为。

**通过后转 [C7](04-acceptance.md#c7)**。实施记录中分开说明接口覆盖、客户端联调和真实宿主验证。
