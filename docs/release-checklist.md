# GitHub + npm 发布检查清单与发布记录

本页按版本记录 GitHub 和 npm 的发布与验证。以下第 1 至 5 节记录 2026-12-15 的首个稳定版 `0.1.0`。后续版本的验证与兼容性说明见对应小节。

## 1. 发布配置

- 包名 `agent-beat`，版本 `0.1.0`，许可证 MIT。
- GitHub 公开仓库：<https://github.com/DrizzleGig/agent-beat>（默认分支 `main`）。
- npm 公共包：`agent-beat`；`latest` → `0.1.0`，`alpha` → `0.1.0-alpha.0`。
- `package.json` 含 `repository` / `homepage` / `bugs` / `author`，bin 路径使用 npm 规范化的 `bin/...` 形式。
- 历史 prerelease `0.1.0-alpha.0` 保留在 `alpha` dist-tag，`0.0.1` 仍是历史占位版本。

## 2. 发布前门禁（通过）

- `npm test`：**264/264**
- `npm run check`：**145 个 JavaScript 文件**
- `npm pack --dry-run --ignore-scripts --json`：**118 文件**
- `node scripts/verify-package.js`：`ok:true`、`packageFiles:118`、`dshEntryLoadable:true`
- `npm run git-metadata:check`、`git diff --check`：通过
- GitHub Actions CI（`.github/workflows/ci.yml`）：`windows-latest` 与 `ubuntu-latest` × Node 20/24 全部通过；release commit `09192c9` 的 CI run success。
- `verify:panel-ui` 与 `verify:panel-ui-writes` 的浏览器检查均通过（后者重跑通过）。
- `npm run release:check` 在干净提交后 READY。

## 3. 执行结果

- 发布提交：`09192c9 release: v0.1.0`。
- tag `v0.1.0` → `09192c9`。
- GitHub release：<https://github.com/DrizzleGig/agent-beat/releases/tag/v0.1.0>（正式 release，非 prerelease）。
- npm publish：`npm publish --registry=https://registry.npmjs.org --access public --tag latest`。
  - `agent-beat@0.1.0`，tarball 118 文件，package size 328.3 kB，shasum `2e7d92f8a1fdc6d6cd9e070bdb924f9b868a6ca1`。
  - 发布后 registry：`latest: 0.1.0`，`alpha: 0.1.0-alpha.0`。
  - 发布过程使用用户浏览器的 Security Key 2FA；未读取或保存任何令牌/密码。
- Registry 安装复核：在全新临时目录与新鲜 npm cache 下 `npm install agent-beat@0.1.0 --registry=https://registry.npmjs.org` 成功；5 个 bin 链接齐全；安装后的 CLI `--help`、`init` 退出 0；`agent-beat/conversation-probes` 导入成功。第一次安装因 registry 传播状态返回 ETARGET，稍后以 fresh cache/prefer-online 重试成功。

## 4. 本轮计划收尾

- 代码审查低风险修复 F7–F10、F1–F4、F5/F6 已完成；中性 CLI 拆分已按用户标准回退。
- 新增 `hostProbe` 注入、`paired` CLI 检查/显式 adopt、conversation-probes package export、Codex/OpenCode 外部终止 adopt e2e、独立进程 paired 崩溃恢复测试。
- POSIX 验证：GitHub Actions ubuntu-latest Node 20/24 全量 264 项测试通过，开发计划 POSIX 验证项已勾选。
- 真实账号/模型/真人确认与需人工操作的作者三项真实任务体验验收仍后置，不冒充完成。

## 5. 事实边界

- 宿主 e2e 是真实 CLI + 本地 mock 模型。
- Antigravity/Kiro 真实适配器、Gemini 交互 `/rewind`、Claude/OpenCode UI 级 rewind/fork 等未在 0.1.0 中声称完成。
- 发布不等于完成这些边界；不要把 mock 验证写成真实用户验证。

## 6. 0.1.1 补丁发布记录（2026-12-15）

- 发布提交 `903c339 release: v0.1.1`（main 经 GitHub API 同步）；tag `v0.1.1`；GitHub release：<https://github.com/DrizzleGig/agent-beat/releases/tag/v0.1.1>。
- npm：`agent-beat@0.1.1`，`latest` → `0.1.1`，`alpha` 保留 `0.1.0-alpha.0`。包含评审修复（私有状态 JSON `null` 拒绝、过期 stale recovery claim 回收）。
- 发布前验证：`npm test` 266/266、`npm run check` 146 JS、pack 118、`verify:package` ok；npm Security Key 2FA 由用户在 Edge 窗口完成。

## 7. 0.2.0 发布记录（2026-12-15）

- 发布提交 `b93ab89 release: v0.2.0`；tag `v0.2.0`；GitHub release：<https://github.com/DrizzleGig/agent-beat/releases/tag/v0.2.0>。
- npm：`agent-beat@0.2.0`，`latest` → `0.2.0`，`alpha` 保留 `0.1.0-alpha.0`。npm 授权页曾过期一次，重试后由用户完成 Security Key；registry 最终可见 0.2.0。
- 发布前验证：`npm test` 270/270、`npm run check` 147 JS、pack 119、`verify:package` ok。包含 0.1.1 评审修复、paired abandon 恢复语义、DSH fork 创建锚点/creation-anchor 分支/paired 结果适配、面板可视化选项与差分编辑。

## 8. 0.3.0 发布记录（2026-12-15）

- 发布提交 `4f2a0c0 release: v0.3.0 - native DSH tools, bundled skill and decision tree view`；tag `v0.3.0`；GitHub release：<https://github.com/DrizzleGig/agent-beat/releases/tag/v0.3.0>。
- npm：`agent-beat@0.3.0`，`latest` → `0.3.0`，`alpha` 保留 `0.1.0-alpha.0`。包括 DSH 原生十个 `beat_*` 工具、随 bundle 自动注册的 Skill、`/agent-beat tree` 只读决策树/自动模式视图；不再需要逐项目 MCP 配置或手工复制 Skill。
- 发布前验证：`npm test` **274/274**、`npm run check` **150 JS**、pack **121**、`verify:package` ok；桌面 profile reload 后工具列表/Skill 目录实际出现 agent-beat 能力，无需 MCP 行。

## 9. 0.4.0 发布记录（2026-12-15）

- 发布提交 `feb4a29 release: v0.4.0 - native DSH right-sidebar decision workbench`（GitHub API 对齐后远端提交 `66f4cab`）；tag `v0.4.0`；GitHub release：<https://github.com/DrizzleGig/agent-beat/releases/tag/v0.4.0>。
- npm：`agent-beat@0.4.0`，`latest` → `0.4.0`，`alpha` 保留 `0.1.0-alpha.0`。包含 DSH Client bundle、原生右侧边栏三栏决策工作台（树/详情/fork 影响预览/自动模式状态）以及 owner-only 只读 RPC。
- 发布前验证：`npm test` **277/277**、`npm run check` **154 JS**、pack **125**、`verify:package` ok；实际 DSH desktop 点击头部“决策树”打开右侧栏并加载一次性账本数据，验证后已清理。

## 10. 0.5.0 发布记录（2026-12-15）

- 发布提交 `631a39d release: v0.5.0 - complete DSH workbench parity and guide-only entry`；tag `v0.5.0`；GitHub release：<https://github.com/DrizzleGig/agent-beat/releases/tag/v0.5.0>。
- npm：`agent-beat@0.5.0`，`latest` → `0.5.0`，`alpha` 保留 `0.1.0-alpha.0`。
- 内容：对齐离线决策树实例的全部只读交互；删除头部“决策树”按钮及 slot 注册，只保留“开始”页指南卡片入口。
- 发布前验证：`npm test` **277/277**、`npm run check` **154 JS**、pack **126**、`verify:package` ok；实际 DSH desktop 打开“开始”卡片后看到了三栏、搜索/文件筛选控件、原/改选路线对照、选项卡、文件/证据 hash、已回退徽标与预览错误安全文案。验证后已清理临时账本。

## 11. 0.6.0 发布说明（2026-12-16）

本版包含按范围保存的三种参与方式、DSH 决策树、遗漏取舍补录、改选影响预览、文件恢复和对话分叉。详见[功能与验证记录](phase-10-decision-review.md)。

- **升级前**停止旧版写入器，将 CLI、面板和 DSH 插件升级到同一版本。旧版 v1 至 v3 账本只读。先执行 `agent-beat migrate --json`，检查后用预览中的版本和哈希确认升级到 v4，原始账本将归档。
- **验证范围**包括本地 301 项测试、临时项目和本地模拟模型驱动的 DSH Web 验证。识别规则可能遗漏选择，也可能提示普通工作。只恢复有可验证快照的项目文件，外部操作不随对话分叉撤回。
- [GitHub 版本页](https://github.com/DrizzleGig/agent-beat/releases/tag/v0.6.0) · [npm 版本页](https://www.npmjs.com/package/agent-beat/v/0.6.0)

## 12. 0.7.0 发布说明（2026-12-16）

[新版 DSH 工作台](phase-11-workbench.md)支持路线高亮、分支折叠、键盘导航和待确认问题定位。选择候选后可以就地核对影响。未保存的输入在浏览同一快照的其他节点时暂存，刷新或切换项目会清空这些输入。

- **升级**。原有 v4 账本无需迁移。旧版 v1 至 v3 仍需先用 `agent-beat migrate --json` 查看升级预览。
- **验证**。本地 302 项测试。隔离的 DSH Web 客户端使用本地模拟模型，文件改选和纯讨论分别通过 30 和 32 项检查，覆盖 360 像素宽的侧栏。
- [GitHub 版本页](https://github.com/DrizzleGig/agent-beat/releases/tag/v0.7.0) · [npm 版本页](https://www.npmjs.com/package/agent-beat/v/0.7.0)

## 13. 0.8.0 发布说明（2026-12-18）

- DSH、Claude Code 和 Codex 的文件钩子共享写入检查。逐项确认和关键处询问会暂停无法对应已选差分或可识别排版调整的改动。待决讨论明确提到的文件也会受到保护。
- 关键处询问会考虑预计结果、影响对象、范围与可逆性。影响不明的提案交给用户决定。已有自动授权的边界保持不变。
- DSH 决策树会提示产物检查失败或文件发生变化。打开“结果与依据”可查看失败项和原因。文件登记、检查通过和没有设置额外检查分别展示。

**升级**　运行 `npm install -g agent-beat@0.8.0`。已使用 v4 账本的项目无需迁移。v1 至 v3 项目先运行 `agent-beat migrate --json` 查看升级预览。

**覆盖边界**　写入检查依赖宿主实际转发的事件。逐项确认会拒绝已转发的已知 shell 和未支持的写入请求。复杂实现和错字修正可能需要人工核对。自动模式仍可能遗漏缺少可见信号的取舍。

详见[写入检查与产物核验](write-review.md) · [GitHub 版本页](https://github.com/DrizzleGig/agent-beat/releases/tag/v0.8.0) · [npm 版本页](https://www.npmjs.com/package/agent-beat/v/0.8.0)

## 14. 0.9.0 发布说明（2026-12-18）

- 在 DSH 决策树搜索 `report.md:3`，可找到影响第 3 行的决定。打开“结果与依据”查看哪些字段已按选择修改、哪些仍是原文。文件在外部改动后，刷新会清除失效的行号。独立面板、`agent-beat compile --json` 和 `beat_compile` 也提供可核验的位置。
- DSH、Claude Code 和 Codex 会比较同一文件改动前后的文本。自动模式能识别更多未提案的取舍，例如更换报告读者、改变保存期限或调整 SQL 比较条件。
- 对于未绑定提案的已有 JSON 对象或数组文件，若两版合计不超过 128 Ki 个代码单元，且能核实只有字符串外的空白变化，写入检查可放行这次排版调整。

**升级**　运行 `npm install -g agent-beat@0.9.0`。请同步升级 CLI、面板和 DSH 插件。v4 账本无需迁移，v1 至 v3 项目先运行 `agent-beat migrate --json` 查看迁移预览。

**限制**　同一选项的全部变化仍需一次提交，部分落实会提示核验失败。写入检查依赖宿主转发的事件。30 条合成样本中，自动模式漏掉了 16 条重要取舍中的 3 条。样本参与了规则开发，不能据此推断实际使用的准确率。

详见[按行追溯与决策发现](v0.9-development.md) · [GitHub 版本页](https://github.com/DrizzleGig/agent-beat/releases/tag/v0.9.0) · [npm 版本页](https://www.npmjs.com/package/agent-beat/v/0.9.0)

## 15. 0.10.0 发布说明（2026-12-18）

- 同一个决定可以分步修改单个 UTF-8 文件。中断后用 `agent-beat compile --json` 查看进度。若显示 `awaiting-record`，核对后按原操作号补登记，不必重复写入。中途可以封存部分结果并回退到第一步之前。
- 在 DSH、独立面板或本地 `agent-beat compare --id <改选节点>` 对照改选前后两次登记的实际文件内容。连续修改同一文件时，可追溯后续登记的版本。
- 分步执行使用 v5 账本，防止旧版将中间步骤误登记为完成。DSH 会在写入前复核文件和 Git 暂存区，遇到外部修改时保留现场。

**安装与升级**　运行 `npm install -g agent-beat@0.10.0`。请同步更新 CLI、MCP、面板、钩子和 DSH 插件，并重启旧进程。普通 v4 项目无需迁移。v1 至 v3 项目先用 `agent-beat migrate --json` 查看常规升级预览。

**仅在需要分步执行时升级到 v5**　先停用所有旧写入器，运行 `agent-beat migrate --steps --json`，确认后用预览中的修订号和哈希执行 `agent-beat migrate --steps --apply --expected-revision <revision> --expected-hash <hash>`。升级会归档原件。0.9.0 无法读写 v5，回退文件不会降级账本。

**范围**　分步执行限单个已有文件，支持 2 至 8 项顺序明确、可唯一定位的文本替换。结果对照限改选节点与直接原节点。DSH 中断恢复已在隔离环境使用真实宿主和本地模拟模型验证。

详见[分步执行与结果对照](execution-and-results.md) · [GitHub 版本页](https://github.com/DrizzleGig/agent-beat/releases/tag/v0.10.0) · [npm 版本页](https://www.npmjs.com/package/agent-beat/v/0.10.0)

## 16. 1.0.0 发布核对

使用[版本说明与升级指南](v1.0.0.md)核对兼容边界。默认 v4、单文件 v5、跨文件 v6。检查主程序、MCP、面板及两种钩子的实际加载路径。DSH 通过 `/agent-beat help` 显示加载的版本。旧进程均需重启。

从包含两个历史提交的干净源码运行 `npm ci`、`npm run check`、`npm test`、`npm run evaluate:decisions`、`npm run verify:panel-ui` 和 `npm run verify:panel-ui-writes`。另用隔离环境验证 DSH。确认跨版本用例没有跳过。核对 `package-lock.json` 的根版本和依赖、所有新文件及 `git diff --check`。

要复核实际归档，在同一 PowerShell 进程中将三个变量指向已核对的本地文件。以下流程不发布。

```powershell
$env:AGENT_BEAT_V090_TGZ = (Resolve-Path '..\archives\agent-beat-0.9.0.tgz').Path
$env:AGENT_BEAT_V0100_TGZ = (Resolve-Path '..\archives\agent-beat-0.10.0.tgz').Path
npm pack --ignore-scripts --pack-destination ..\archives
$env:AGENT_BEAT_CANDIDATE_TGZ = (Resolve-Path '..\archives\agent-beat-1.0.0.tgz').Path
Get-FileHash -LiteralPath $env:AGENT_BEAT_CANDIDATE_TGZ -Algorithm SHA256
npm run verify:package
node --test test/step-compat.test.js test/migration.test.js
```

确认 `candidateMatched` 为真。验证脚本逐字节核对同环境重新打包的文件，再安装指定归档。检查五个命令、DSH 入口、两种 MCP 协议及工具列表。兼容测试核对原版归档哈希，保留运行中的两个 MCP 和两个已登录面板，检查 v5 最后一步已写未登记时升级至 v6、旧入口拒绝、新版补登记、重试和文件回退。

发布前在候选提交运行 `npm run release:check`，另核对 GitHub Actions、标签和 npm 版本占用。公开发布需要明确授权。发布后再记录 Git 提交、标签、Release 附件、npm 下载包及完整性校验，重新从公开源安装验证。
