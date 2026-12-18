# agent-beat 开源调研与选型

2026-12-14 · [开发方案](development-plan.md) · [本机基线](phase-0-review.md)

**最值得先读的三个项目**是 [AgentPermit 的审批测试](https://github.com/spacesky-cell/agentpermit/blob/9aa88360b00fad08654ab5782b125a4a186ac24c/tests/test_approval_security.py#L80-L134)、[opcflow 的失效判断](https://github.com/nvrenshiren/opcflow/blob/58186ebe6d2582fa7837c1b9987d6dc3d4d43fe3/core/derive.ts#L6-L50)和 [StepBack 的恢复测试](https://github.com/Archerkattri/stepback/blob/024c3ba7e3976a18005d0d3cb89b7d3149c571c7/tests/test_hardening.py#L111-L217)。它们分别回答了三个问题。两次重试会不会重复使用同一份授权？依据变了还能沿用选择吗？回退会不会覆盖用户在任务外做的修改？

建议保留自己的决策对象和文件事务，只在 MCP 层试用官方 SDK。第一版的决策卡要能回答**人选了什么、依据是什么、允许改哪里、实际改了什么、现在还能退到哪里**。

## 2026-12-16 更新 · 什么时候让人选择，怎么从选择处继续

| 开源项目与一手资料 | 适用问题 | 在 agent-beat 中的实现与取舍 |
| --- | --- | --- |
| [OpenCode Question](https://opencode.ai/docs/tools/#question) | 执行中如何交给用户。问题包含候选并支持自由回答。 | 把问题、推荐理由、费用、风险与维持现状的理由放在同一节点。自定义原文和结构化目标先存草稿，再由人确认。见 [工作台](../src/hosts/dsh/client.js)。 |
| [OpenAI Agents SDK 人工确认](https://github.com/openai/openai-agents-python/blob/main/docs/human_in_the_loop.md) | 一次运行怎样暂停等待审批，再凭状态继续。 | 把授权、待选问题、决定回执分开。已在等人的决定不能被未来的自动模式放行。审批只覆盖已核对的内容，也可以取消。见 [请求](../src/core/requests.js) 与 [授权](../src/core/delegations.js)。 |
| [LangGraph time travel](https://docs.langchain.com/oss/python/langgraph/use-time-travel) | 怎样从历史检查点建立新分支。后继节点会重新执行，外部调用也可能重复。 | 旧记录保留，回退前计算后继依赖，改选创建新编号。外部副作用不随文件恢复，续接使用待发送草稿。见 [回退](../src/core/rollback.js)。 |
| [Pi 会话格式](https://docs.pi.dev/latest/session-format) | 用稳定编号和父编号保存多条对话路线。 | 决策分支用 `forkedFrom` 标记，文件、事实和显式依赖另外建图。原会话和派生会话用宿主日志关联。见 [图](../src/core/graph.js) 与 [宿主日志](../src/hosts/dsh/branches.js)。 |
| [Aider Git integration](https://aider.chat/docs/git.html) | 如何避免撤回 AI 工作时抹去用户已有编辑。Aider 会保护已有未提交内容。 | 保存实际写入前的文件版本，核验写后状态和连续性。目标发生漂移就停止。保留 Git 索引和工作目录里的用户原始修改，不自动创建 Git 提交。见 [快照](../src/core/snapshots.js)。 |

### 如何识别值得记录的选择

这些项目分别处理交互、授权、分支与内容保护。要知道“某一步是否值得询问”，还需判断哪几种合理结果会发生变化。agent-beat 在 [提案分析](../src/core/discovery.js) 和 [宿主观察](../src/hosts/dsh/observation.js) 中区分三个时机。

- **行动前**由助手列出会改变结果的备选。默认行为、口径、范围、受众、成本和承诺都是强信号。分级结合候选差异、字段、路径和风险。
- **写入前**检查变化的文本与未决问题。普通读文件和机械执行不构造问题，发现未登记的相关变化时要求先提案。
- **回答后**提示公开文本中的可能遗漏，同一回答里的不同取舍可以逐条补录或忽略。补录记录新的决策点，无法重建未被宿主记录的旧文件。

以上是设计借鉴，没有引入这些项目的运行时依赖。下一步校准应分开统计漏掉的选择、被误当成决策的执行步骤，以及被重复询问的同一选择。测试应包括同一任务改写表达、不同语言、纯文本任务和多个独立文件。详见[当前实现与验证](phase-10-decision-review.md)。

## 分步执行与结果追溯

- [scikit-learn 分组交叉验证](https://scikit-learn.org/stable/modules/cross_validation.html#group-k-fold)以组为单位隔离训练与评估样本。同一任务的多次改写和重试应放在同一组，避免把见过的表达当成独立验证。
- [Git diff 的行比较策略](https://git-scm.com/docs/git-diff#Documentation/git-diff.txt---diff-algorithm)区分多种行对齐算法。这里需要的是对两个已登记版本的可复核说明。对小文件在内存对齐，对超限输入明确降级，避免运行工作区中的外部差异工具。
- [Git blame 对无法归属行的处理](https://git-scm.com/docs/git-blame#Documentation/git-blame.txt---ignore-revltrevgt)保留无法判定的情况。文件前后哈希连续只证明版本相接。某一字段是否仍在原位置需要另外核对。

## 早期调研

## 如何读这份对照

通过 GitHub 中英文检索、仓库文件与官方协议文档筛选。关键词包括 `approval gate MCP`、`human-in-the-loop`、`decision ledger`、`PreToolUse`、`checkpoint rewind`、`人工审批`、`产物失效`。入选条件是有可追溯的实现、测试、设计记录或格式规范，且能改变一项开发选择。

共选取 **15 个代码项目和 1 份决策记录规范**。项目名指向仓库，文件及许可链接按查阅的提交或版本固定。表内“测试”表示读过相应上游用例，未在本机运行这些项目。设计记录、产品文档与实测分开标注。许可栏按仓库原文记录，未复制第三方代码或引入依赖。

## 1. 审批和证据工具

| 项目及许可 | 可复核的设计或实现 | 对 agent-beat 的取舍 |
|---|---|---|
| [AgentPermit](https://github.com/spacesky-cell/agentpermit) · [MIT](https://github.com/spacesky-cell/agentpermit/blob/9aa88360b00fad08654ab5782b125a4a186ac24c/LICENSE) | [中文说明](https://github.com/spacesky-cell/agentpermit/blob/9aa88360b00fad08654ab5782b125a4a186ac24c/README_CN.md#L7-L16)描述独立工作区、MCP 和面板。[审批测试](https://github.com/spacesky-cell/agentpermit/blob/9aa88360b00fad08654ab5782b125a4a186ac24c/tests/test_approval_security.py#L48-L134)覆盖相同请求复用和并发消费。[差异计算](https://github.com/spacesky-cell/agentpermit/blob/9aa88360b00fad08654ab5782b125a4a186ac24c/agentpermit/snapshot_diff.py#L36-L90)限制处理规模 | 给每个待审请求稳定 ID，放行时检查请求摘要并只消费一次。保留用户工作区，只快照相关文件，无需复制整个仓库或让插件代跑所有命令 |
| [opcflow](https://github.com/nvrenshiren/opcflow) · [MIT](https://github.com/nvrenshiren/opcflow/blob/58186ebe6d2582fa7837c1b9987d6dc3d4d43fe3/LICENSE) | [从哈希派生状态](https://github.com/nvrenshiren/opcflow/blob/58186ebe6d2582fa7837c1b9987d6dc3d4d43fe3/core/derive.ts#L6-L50)、[复审测试](https://github.com/nvrenshiren/opcflow/blob/58186ebe6d2582fa7837c1b9987d6dc3d4d43fe3/tests/core.test.ts#L49-L92)、[审批与模型工具分离](https://github.com/nvrenshiren/opcflow/blob/58186ebe6d2582fa7837c1b9987d6dc3d4d43fe3/server/mcp.ts#L26-L40)。[观察和拦截模式](https://github.com/nvrenshiren/opcflow/blob/58186ebe6d2582fa7837c1b9987d6dc3d4d43fe3/tests/write-gate.test.ts#L104-L145)有独立测试 | 记录输入版本，原文改变时标记下游待复核。首版只追踪显式依赖、同一文件版本和同一事实的前后关系，省去全套角色与派单系统 |
| [approvals-mcp](https://github.com/larioscow/approvals-mcp) · [MIT](https://github.com/larioscow/approvals-mcp/blob/8e02ab0d2e80f849797aa230b844fc10118a9bad/LICENSE) | [工具清单与拒绝测试](https://github.com/larioscow/approvals-mcp/blob/8e02ab0d2e80f849797aa230b844fc10118a9bad/packages/mcp-server/test/server.test.ts#L56-L105)、[无交互能力时保留 pending](https://github.com/larioscow/approvals-mcp/blob/8e02ab0d2e80f849797aa230b844fc10118a9bad/packages/mcp-server/test/server.test.ts#L168-L197)、[并发执行测试](https://github.com/larioscow/approvals-mcp/blob/8e02ab0d2e80f849797aa230b844fc10118a9bad/packages/core/test/service.test.ts#L196-L225) | 模型不能批准自己的提案。限制 `beat_decide` 为转交草稿或查询可信回执。对外部副作用仅记录结果，本地的一次消费无法保证远端恰好执行一次 |
| [Writ](https://github.com/infinri/Writ) · [MIT](https://github.com/infinri/Writ/blob/82824dfc6e6ee6dc35b24965f8c5b66c7968fa67/LICENSE) | [计划变动后重新审批](https://github.com/infinri/Writ/blob/82824dfc6e6ee6dc35b24965f8c5b66c7968fa67/README.md#L98-L112)。[内容指纹测试](https://github.com/infinri/Writ/blob/82824dfc6e6ee6dc35b24965f8c5b66c7968fa67/broker/src/approval.rs#L2199-L2235)覆盖向用户展示的字段。[幂等键测试](https://github.com/infinri/Writ/blob/82824dfc6e6ee6dc35b24965f8c5b66c7968fa67/broker/src/approval.rs#L2364-L2385)检查复用请求 | 把选项、代价、目标、证据和策略一起绑定到用户看到的版本。改变选项正文也要重新确认。保留本地 JSON 存储，暂缓引入独立服务与图数据库 |
| [PolicyApprovalGate](https://github.com/nobuo-miura/PolicyApprovalGate) · [MIT](https://github.com/nobuo-miura/PolicyApprovalGate/blob/c67636adcf913821e473bfa95968a2ec6337f977/LICENSE) | [hook 响应](https://github.com/nobuo-miura/PolicyApprovalGate/blob/c67636adcf913821e473bfa95968a2ec6337f977/internal/hook/hook.go#L43-L76)和 [Codex 原生 patch 夹具](https://github.com/nobuo-miura/PolicyApprovalGate/blob/c67636adcf913821e473bfa95968a2ec6337f977/cmd/policygate/patchtool_test.go#L16-L51)展示协议差异 | 各宿主保存脱敏输入和预期输出，覆盖多文件 patch、重命名两端及原生编辑。内部 `ask` 仅建议询问，不能直接套用同名宿主字段 |
| [Agent Ledger](https://github.com/sprintagency-it/agent-ledger) · [Apache-2.0](https://github.com/sprintagency-it/agent-ledger/blob/52d5b1b8021d3bf169b18dec4e0c07faa9abcfb7/LICENSE) | [范围与既有脏文件](https://github.com/sprintagency-it/agent-ledger/blob/52d5b1b8021d3bf169b18dec4e0c07faa9abcfb7/tests/agent-ledger.test.mjs#L137-L200)、[重复摄取测试](https://github.com/sprintagency-it/agent-ledger/blob/52d5b1b8021d3bf169b18dec4e0c07faa9abcfb7/tests/agent-ledger.test.mjs#L270-L295)、[事件脱敏](https://github.com/sprintagency-it/agent-ledger/blob/52d5b1b8021d3bf169b18dec4e0c07faa9abcfb7/src/redaction.mjs#L11-L62) | 写前记录基线，重复 verify 复用同一产物版本。只把本次变动归到决策，保留既有未提交内容。先脱敏再存摘要，自检通过不能替代人选方案 |

### 两个容易混淆的动作

AgentPermit 的[客户端重试流程](https://github.com/spacesky-cell/agentpermit/blob/9aa88360b00fad08654ab5782b125a4a186ac24c/README_CN.md#L47-L55)处理某次工具请求。opcflow 的[审批状态](https://github.com/nvrenshiren/opcflow/blob/58186ebe6d2582fa7837c1b9987d6dc3d4d43fe3/core/derive.ts#L6-L28)描述某版内容是否仍获认可。agent-beat 同时需要这两种语义。

例如用户选择“迁移到 v2”，这条选择可以长期保留。第一次允许修改 `src/api.ts` 的凭据，只适用于这次动作。补改另一文件、换成删除或提交远端，都要重新判定。若原文件被人改过，保留当时的选择和依据，同时让过期的写入计划失效。

## 2. 文件回退与中断恢复

| 项目及许可 | 上游证据 | 对本项目的取舍 |
|---|---|---|
| [StepBack](https://github.com/Archerkattri/stepback) · [MIT](https://github.com/Archerkattri/stepback/blob/024c3ba7e3976a18005d0d3cb89b7d3149c571c7/LICENSE) | [操作日志](https://github.com/Archerkattri/stepback/blob/024c3ba7e3976a18005d0d3cb89b7d3149c571c7/src/stepback/journal.py#L20-L96)、[未完成操作恢复](https://github.com/Archerkattri/stepback/blob/024c3ba7e3976a18005d0d3cb89b7d3149c571c7/src/stepback/engine.py#L88-L145)、[暂存区与损坏恢复](https://github.com/Archerkattri/stepback/blob/024c3ba7e3976a18005d0d3cb89b7d3149c571c7/tests/test_hardening.py#L192-L257)及[活跃持有者与进程退出](https://github.com/Archerkattri/stepback/blob/024c3ba7e3976a18005d0d3cb89b7d3149c571c7/tests/test_hardening.py#L346-L390) | 保留先预览、只恢复选中文件、验证暂存区、故障重启四组用例。新项目还需同时恢复账本。暂不写入任何 Git 引用 |
| [agent-undo](https://github.com/peaktwilight/agent-undo) · [Apache-2.0](https://github.com/peaktwilight/agent-undo/blob/b8317dd8aa8215f9938b40464d62b04cb7e7a383/LICENSE) | [文件恢复](https://github.com/peaktwilight/agent-undo/blob/b8317dd8aa8215f9938b40464d62b04cb7e7a383/src/restore.rs#L30-L111)区分原本不存在和已有文件。[会话恢复](https://github.com/peaktwilight/agent-undo/blob/b8317dd8aa8215f9938b40464d62b04cb7e7a383/src/restore.rs#L127-L155)按文件选择会话内首次写前状态 | 对同一文件保留写前字节、写后摘要及是否存在。用显式决策和操作 ID 确定边界，避免按最近几秒的变动推断作者 |
| [Cline](https://github.com/cline/cline) · [Apache-2.0](https://github.com/cline/cline/blob/df56020eed56a6f375e39f04746968d41d0b4df6/LICENSE) | [检查点文档](https://github.com/cline/cline/blob/df56020eed56a6f375e39f04746968d41d0b4df6/docs/core-workflows/checkpoints.mdx#L7-L44)描述独立 Git 快照和比较入口 | 面板先看差异，再选择是否回退。首版只处理登记的文件，保留对话与历史，不引入第二个 Git 仓库 |
| [LangGraph](https://github.com/langchain-ai/langgraph) · [MIT](https://github.com/langchain-ai/langgraph/blob/5bb7f06ed48dbf032e1d072de27cbcf4f2c6d5a1/LICENSE) | [interrupt 恢复语义](https://github.com/langchain-ai/langgraph/blob/5bb7f06ed48dbf032e1d072de27cbcf4f2c6d5a1/libs/langgraph/langgraph/types.py#L976-L1005)、[无效恢复输入测试](https://github.com/langchain-ai/langgraph/blob/5bb7f06ed48dbf032e1d072de27cbcf4f2c6d5a1/libs/langgraph/tests/test_interruption.py#L149-L216)及[官方说明](https://docs.langchain.com/oss/python/langgraph/interrupts) | 等人回答时释放锁。恢复时校验请求与答案，重试不能再次写事实、执行命令或发送外部请求。无需将小型状态机迁入图编排框架 |

## 3. 决策解释、协议与宿主

| 项目及许可 | 证据与用途 |
|---|---|
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) · [MIT](https://github.com/Fission-AI/OpenSpec/blob/57be58912f2583fdfde82b32dd79ab3e7ad840b8/LICENSE) | [默认结构](https://github.com/Fission-AI/OpenSpec/blob/57be58912f2583fdfde82b32dd79ab3e7ad840b8/schemas/spec-driven/schema.yaml#L161-L201)和[实施前置条件](https://github.com/Fission-AI/OpenSpec/blob/57be58912f2583fdfde82b32dd79ab3e7ad840b8/schemas/spec-driven/schema.yaml#L264-L273)把意图、规格、设计与任务连起来。已有规范文件可以作为只读证据与验收依据，无需让用户再填一遍需求 |
| [Microsoft Agent Governance Toolkit](https://github.com/microsoft/agent-governance-toolkit) · [MIT](https://github.com/microsoft/agent-governance-toolkit/blob/4545eb1422064064acc067721d857727a13c3a65/LICENSE) | [已接受的 ADR 0030](https://github.com/microsoft/agent-governance-toolkit/blob/4545eb1422064064acc067721d857727a13c3a65/docs/adr/0030-action-bound-approval-protocol.md#L92-L120)提出具体动作、参数摘要与策略版本的绑定。借鉴其[执行前复核](https://github.com/microsoft/agent-governance-toolkit/blob/4545eb1422064064acc067721d857727a13c3a65/docs/adr/0030-action-bound-approval-protocol.md#L237-L254)。这是一份设计记录，尚不能证明某个运行环境已启用。跨组织身份与多级审批留待以后 |
| [CHAP](https://github.com/BrightbeamAI/chap) · [Apache-2.0](https://github.com/BrightbeamAI/chap/blob/d58558a6cd45f8b581b16d9ae8499221e0991202/LICENSE) | [核心审计规范](https://github.com/BrightbeamAI/chap/blob/d58558a6cd45f8b581b16d9ae8499221e0991202/core/SPEC.md#L207-L247)区分真正生效的调用和被拒请求。审计可记录拒绝原因，回放事实时排除拒绝事件。首版不实现 A2A 协调层 |
| [Agent Decision Records](https://github.com/me2resh/agent-decision-record) · [CC BY 4.0，规范](https://github.com/me2resh/agent-decision-record/blob/aac0f06b48eb20e9e9e54fe46764d1885e5c97ac/LICENSE) | [替代关系、批准者与取舍](https://github.com/me2resh/agent-decision-record/blob/aac0f06b48eb20e9e9e54fe46764d1885e5c97ac/SPEC.md#L24-L70)有助于解释当时放弃了哪些方案。将来可以从账本导出可评审的 Markdown，避免双向编辑两个事实来源 |
| [OpenAI Codex](https://github.com/openai/codex) · [Apache-2.0](https://github.com/openai/codex/blob/8b7448bd1489ccff187abb4d59a35809f9fd020d/LICENSE) | 本机 CLI 对应标签的 [PreToolUse 拒绝测试](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/hooks/src/events/pre_tool_use.rs#L414-L443)、[不支持 ask 时的行为](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/hooks/src/events/pre_tool_use.rs#L612-L634)、[MCP 提问策略](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/codex-mcp/src/elicitation.rs#L712-L720)。需要用真实工具调用分别验证能否拒绝与能否提问 |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) · [仓库许可说明](https://github.com/modelcontextprotocol/typescript-sdk/blob/afbf9de8303246c7af7a60fa5baa5c85fe6e20db/LICENSE) | [v2 与 v1 分支说明](https://github.com/modelcontextprotocol/typescript-sdk/blob/afbf9de8303246c7af7a60fa5baa5c85fe6e20db/README.md#L1-L9)、[服务端样例](https://github.com/modelcontextprotocol/typescript-sdk/blob/afbf9de8303246c7af7a60fa5baa5c85fe6e20db/examples/dual-era/server.ts#L1-L21)、[双协议客户端测试](https://github.com/modelcontextprotocol/typescript-sdk/blob/afbf9de8303246c7af7a60fa5baa5c85fe6e20db/examples/dual-era/client.ts#L16-L49)。适合做 stdio 集成测试。下文列出包级别的选择 |

## 4. 会改变实施顺序的协议差异

1. **MCP 包名和协商方式。** 查阅的 [server](https://github.com/modelcontextprotocol/typescript-sdk/blob/afbf9de8303246c7af7a60fa5baa5c85fe6e20db/packages/server/package.json#L1-L19) 与 [client](https://github.com/modelcontextprotocol/typescript-sdk/blob/afbf9de8303246c7af7a60fa5baa5c85fe6e20db/packages/client/package.json#L1-L19) 清单均标为 2.5.0、Node ≥20、Apache-2.0。根目录[许可过渡说明](https://github.com/modelcontextprotocol/typescript-sdk/blob/afbf9de8303246c7af7a60fa5baa5c85fe6e20db/LICENSE#L1-L5)还涉及历史 MIT 贡献。建议从 `@modelcontextprotocol/server` 和测试用 `@modelcontextprotocol/client` 试起，接入时锁定实装版本与依赖。验证旧客户端 `initialize` 和新客户端 `server/discover` 两条路径。只有兼容实验失败才评估交接稿中的 v1 单包。
2. **提问可以失败。** [2025-11-25 规范](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation)与[2026-07-28 规范](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)分别覆盖不同的交互流程。请求被拒、用户关闭窗口、宿主不支持、连接中断均不能视为同意。客户端能力声明只说明协议能力，可信的人机交互还要单独验证。
3. **Codex 的 `ask` 不能充当拦截。** [官方 hooks 文档](https://developers.openai.com/codex/hooks/)说明 `apply_patch` 的 patch 文本在 `tool_input.command`。应给阻断返回显式 `deny`，给建议保留宿主默认权限流程。文档还说明 `mcp_tool` hook 可利用已有连接，服务不可用时可能放行。它值得测延迟，不能据此承诺故障时必拦。
4. **每个宿主保留自己的响应格式。** [Claude Code](https://code.claude.com/docs/en/hooks) 的 `PreToolUse` 使用 `hookSpecificOutput.permissionDecision`。[Gemini CLI](https://geminicli.com/docs/hooks/reference/) 的 `BeforeTool` 使用 `decision` 和 `reason`。对同一份 core 结论，分别测试拒绝、建议、放行和宿主异常，避免把协议差异写进风险策略。

## 5. 开发前如何利用这些项目

| 首批工作 | 最小可交付物 | 对照用例 |
|---|---|---|
| 拍板授权 | 带内容摘要的单次请求和重试回执 | AgentPermit 的重复请求、Writ 的选项变化、approvals-mcp 的并发竞争 |
| 失效传播 | 从一条事实追踪到后续决策和文件版本 | opcflow 的原文变化、删除、重新送审 |
| 文件回退 | 恢复单个已修改文件、撤回本次新建文件、保护暂存区 | agent-undo 的写前状态、StepBack 的选择性恢复、Agent Ledger 的既有改动 |
| 宿主接入 | 脱敏的真实输入、拦截结果、文件前后哈希 | PolicyApprovalGate 的 patch 夹具、官方 SDK 的双协议样例、Codex 拒绝测试 |

如需验证第三方实现，优先在隔离临时仓库中重放上面四组输入。上游测试通过与否、agent-beat 实测结果和宿主版本要分别记录。
