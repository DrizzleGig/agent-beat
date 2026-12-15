# agent-beat 0.4.0：DSH 原生右侧边栏决策工作台

2026-12-15。对齐 Codex 会话 `ordinal=954` 的三栏决策工作台设计，在已安装的 DSH 0.3.0-rc.2 desktop profile 中实现并实际验证。

## 范围与设计

- **入口**：`conversation.session.header.utilities` 增加“决策树”按钮；点击调用 `ctx.sidebarRight.openTab('agent-beat-tree')`。同时注册 `sidebarRightTabs` 页面类型和右侧指南卡片。
- **原生右栏**：`sidebar.right.pane.tab` 注册 `agent-beat/decision-workbench`，使用 DSH 主题变量 `--dsw-alias-*`，不用 iframe、不替换应用根。
- **三栏只读工作台**：
  - 左：按 `forkedFrom` 展示决策树，可点击节点切换（状态、标题、实际选择）。
  - 中：选中决定的标题、问题、实际选择/来源、推荐项、各选项的动作/理由/代价/结果/风险/变化、证据引文。
  - 右：选中决定的 fork 影响预览（将撤回决定、受影响文件、事实、待办）。
  - 顶部：账本 revision、项目名、刷新、scope 选择；自动模式状态（开启/剩余次数/到期/目标，或未开启）。
- **数据边界**：Client 不直接读文件；Host 注册 owner-only 的 `/agent-beat` RPC：
  - `snapshot`：从当前 live session 解析项目，`bindProject` 再校验项目身份后，返回白名单快照。
  - `preview`：调用既有 `panelRevertPreview(root,{id,fork:true})`，不写账本/文件。
  - 非 owner peer 被拒绝；错误只返回固定安全消息。
- **Root export**：`src/root.js` 同时保留 core API 并由 DSH Loader 以真实包名 `agent-beat` 解析 Host 入口（`dsh/cordis.patch.yml` 的 row name 改为 `agent-beat`）；这样 `dsh.client`/`./client` 与 Host 行属于同一包，Client 才会进入 boot graph。`./dsh` 导出保留兼容。

## 验证

- 单元测试 `test/dsh-workbench.test.js`：快照白名单/无绝对根、自动授权状态、owner-only RPC、snapshot+preview、manifest/Client 注册关键字。
- 实际 DSH desktop 验证：
  - 在 `D:\Agent` 创建一次性 `.agent-beat` 与示例决定（revision 6；提交、产物、证据齐全），点击 DSH 头部“决策树”打开真正在右侧栏显示的 `Agent Beat 决策工作台`，并点击刷新。
  - 右栏实际显示三栏：决策树节点 `d-0001`；决定详情（题面、实际选择、AI 推荐、两个选项、理由/代价/结果/风险/变化、证据）；影响预览（将撤回 1 决定、1 文件、1 事实、1 待办，`demo.state after → —`）。
  - 自动模式显示未开启文案。验证后删除一次性账本/文件并刷新，面板回到未初始化提示；不保留测试数据。
- 全量：`npm test` 277/277、`npm run check` 154 JS、pack、`verify:package` 通过（具体见发布记录）。

## 边界

- 本版是**原生可视化只读工作台**：节点点击只切换详情/预览；改选、自由输入、确认、执行回退、授予/撤销自动授权仍通过独立本地终端或已认证本地面板，不在 DSH Client 中伪造成可信确认入口。
- 影响预览只对可回退的已提交决定有完整内容；无产物/不可回退时面板显示安全的预览错误。
- 实际 DSH 验证使用了本机 desktop profile 与一次性临时账本。未使用真实模型或真人确认。

## 发布

- 提交 `feb4a29 release: v0.4.0`，tag `v0.4.0`，GitHub release 与 npm `latest` 均为 0.4.0。
