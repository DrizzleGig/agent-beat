# C0 · 确认接手的版本

**任务指令**　先在本机确认代码齐全，复测接手前的行为并写入[进度表](progress.md)。只在 agent-beat 工作，不接触其他插件。检查完成后进入 C1，无须等待下一条指令。

## 开始时执行

```powershell
Set-Location -LiteralPath 'D:\Agent\agent-beat'
git rev-parse --show-toplevel
git log -1 --oneline
git status --short --branch --untracked-files=all
node --version
npm --version
node handoff/dsh/check.mjs
npm run check
npm test
```

逐条留意退出码。Windows PowerShell 若拦截 `npm.ps1`，使用 `npm.cmd` 即可，不要改执行策略。看中文 Markdown 使用 `Get-Content -Encoding UTF8`。

- 交接依据是整个工作区。2026-12-14 的 `main` / `9cc84b1` 加上本地已修改和未跟踪文件共同组成 1B。先记下旧差异。后续 `git diff` 只覆盖已跟踪文件，要同时看 `git status --short --untracked-files=all`。
- [只读检查](check.mjs)只核对[清单](1b.sha256)中的 72 个既有文件，包含代码、测试、示例、脚本与原始文档。首次完整交接预期 `identical=72`。不比较新增文件、Git 历史与交接材料自身。内容变动含换行差异都会列入 `changed`。后续开发出现变化正常，**不要改清单或还原文件来追求全匹配**。
- `unavailable` 表示文件缺失、不可读或路径异常。先核对当前目录和本机原工作区。新阶段已移动文件时，检查新位置、引用和回归证据。若只有旧副本，报告缺失列表，避免在错误位置开发。清单不含文件内容，不能用来恢复原件。
- 交接时 Windows 两个 Node 版本各通过 115 项，语法检查 45 项。记录当前版本实测统计。若只有一种 Node 版本，先用可用版本完成工作，另一环境标待验证。基线失败先单独复跑失败文件，保留既有问题与新回归的区分。

## 现有功能定位

| 阶段 | 已落地行为 | 优先检查的源码与测试 |
|---|---|---|
| 0A | 单写者、版本冲突、哈希、备份、失锁阻止提交 | [ledger](../../src/core/ledger.js)、[lock](../../src/core/lock.js)、[并发测试](../../test/lock.test.js) |
| 0B | 每个 scope 一次一个未决问题。区分预览、展示、草稿和确认。保留带类型的事实版本 | [requests](../../src/core/requests.js)、[decisions](../../src/core/decisions.js)、[回执测试](../../test/decisions.test.js) |
| 1A | 证据、路径、风险分级与受限自动选择。授权最长 30 分钟或 5 次，先到为止 | [delegations](../../src/core/delegations.js)、[自动测试](../../test/auto.test.js)、[证据测试](../../test/evidence.test.js) |
| 1B | 账本 v3，原始字节快照、登记、核验、依赖回退、改选分支和异常隔离 | [产物](../../src/core/artifacts.js)、[回退](../../src/core/rollback.js)、[事务](../../src/core/transaction.js)、[恢复测试](../../test/recovery.test.js) |
| 1B | 文件反查、离线页面、为新对话生成当前上下文 | [graph](../../src/core/graph.js)、[页面](../../src/panel/tree.html)、[分支测试](../../test/rollback.test.js) |

**容易误读的地方**

- 根目录 `package.json` 定义的是 Node ≥20、ESM、MIT。交接时运行依赖为零。保持 core 无宿主和 SDK 依赖，MCP 适配层可以按需要引入已核实的包。
- v1/v2 账本只读，显式预览和升级只针对 agent-beat。旧记录不能凭空补造可撤回快照。不要因历史报告提到 v2 而降级。见 [ADR 0005](../../docs/adr/0005-recoverable-forks.md)。
- `docs/phase-0-review.md` 中 B1–B8 是旧版缺陷的历史复测。回归要守住已有修复，包括请求复用、证据、草稿、路径、并发、类型、锁和版本检查。
- 参考[本地操作与限制](../../docs/phase-1b-report.md)和[产品体验](../../docs/decision-tree.md)。在独立交互终端可运行 `npm run demo:fork`，依次输入 `auto`、`revert d-0001`、`2`、`yes`。临时案例把错误合并的一行 100 件改成编号 00127 的 40 件与编号 127 的 60 件。没有 TTY 时运行 `node --test test/auto.test.js test/rollback.test.js`，标明仅做自动测试，不要伪造人工体验。

**完成 C0 后**记录环境、缺失或既有差异、测试统计和最小复现，再打开 [C1](02-read.md#c1)。
