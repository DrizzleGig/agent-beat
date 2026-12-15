# agent-beat · 从结果回到决定

2026-12-14 · 本地 CLI 与离线决策树 · [开发计划](development-plan.md) · [账本升级](adr/0005-recoverable-forks.md) · [自动授权与自定回答](phase-1a-report.md)

## 先看一条完整路线

直接用浏览器打开[离线决策树示例](../src/panel/tree.html)。页面中的四个节点为示意数据。点“原路线”或“改选路线”能查看原推荐、当时的实际选择、依据与输出。可搜索编号和问题，也可以按文件筛选。查看改选影响只根据导出的依赖估算，不会访问工作区。

要实际执行一次，在本地交互终端运行以下示例。只会在临时目录生成两条订单、汇总文件和独立账本，退出时清理。

```powershell
Set-Location 'D:\Agent\agent-beat'
npm run demo:fork
```

1. 输入 `auto`。示例按整数汇总，商品 00127 和 127 合成了同一行。总数检查通过，业务含义仍然错误。
2. 核对回退范围，输入 `revert d-0001`。程序恢复报表的原始标题，保留原路线。直接按回车会取消。
3. 输入 `2` 和 `yes`。新路线把两种商品分开，分别为 40 件和 60 件，总计 100 件。两条路线都能看到原推荐、实际选择和来源。

若输入 `C`，示例只保留自定原文，临时项目退出时会清理。真实项目可继续用 `decide --id 新编号 --changes changes.json` 补差分，然后在交互卡片选 `D` 复核。不得用命令行参数代替确认。

## 已有项目

在目标项目根目录使用 Node.js 20 或更高版本。先按 [README](../README.md#work-in-a-project) 建立决定。请将 `.agent-beat/` 放在版本控制和共享目录之外，快照会保留完整文件内容。若根目录有 `.git`，需要本地 Git 只读核对暂存区。

```powershell
$beat = 'D:\Agent\agent-beat\bin\agent-beat.js'
node $beat status
node $beat migrate --json
```

旧账本先只读核对升级预览。只有需要升级且确认版本和摘要后，才用实际值运行 `migrate --apply --expected-revision N --expected-hash HASH`。v1 和 v2 的原件保存在项目的 `.agent-beat` 目录。旧决定缺少快照，不能追溯补造。

### 第一步，先保存原始状态

以下以已提交的 d-0001 为例。决定声明了两个目标，已有 `src/api.ts` 和将要创建的 `docs/migrate-v2.md`。两级父目录都应存在。提案时用 `--paths` 指定完整目标组，可用 `--depends-on '["d-0000"]'` 声明真实存在的上游决定，示例编号需替换。

```powershell
node $beat artifact --phase prepare --id d-0001 --operation api-edit-1
node $beat gate --tool write --operation api-edit-1 --paths '["src/api.ts","docs/migrate-v2.md"]'
```

`prepare` 逐份存原始字节，单文件上限 10 MiB。原来不存在的文件有单独标记。拒绝敏感路径、内部元数据、目录联接、符号链接、多重硬链接和跨目录越界。若要附带写后检查，给 `prepare` 加 `--checks checks.json`。可使用按字节匹配的 `file` 引文、JavaScript 模块的 `node-check` 和 JSON 标量断言。下面是一例。

```json
[
  {"id":"migration","kind":"file","path":"docs/migrate-v2.md","quote":"v2"}
]
```

授权自动选择、写前登记和宿主执行权限分别处理。`gate` 是即时判定。操作编号必须匹配目标整组、范围和当前基线。尚无宿主强制拦截。由编辑器或被允许的工具完成实际修改。在 `prepare` 与 `record` 之间避免其他进程同时修改目标，登记前请自行核对差异。CLI 无法分辨不同写入者。

### 第二步，保存结果并按文件查找决定

```powershell
node $beat artifact --phase record --id d-0001 --operation api-edit-1
node $beat verify --id d-0001
node $beat tree --path src/api.ts
node $beat show --id d-0001 --json
node $beat tree --html | Set-Content -Encoding utf8 -LiteralPath .agent-beat/tree.html
```

- 已登记的写后哈希与实际文件不符时，`verify` 返回 `ARTIFACT_DRIFT`。附加断言失败仍保留产物供撤回。写前依据与输出同文件时，先验证原快照，再与写后记录和当前内容核对。
- 同一操作编号重试不会重建基线。尚未写入且整组仍匹配时可用 `--phase abort` 放弃该操作。新操作使用新编号。每个决定只绑定一组有效产物，下一次独立编辑应另立决定。
- 导出文件包含选项、决定文本、事实差分、依据路径和哈希。它不含文件原始字节、回执或账本根目录字段。可离线打开，不含联网脚本。每次导出都是独立的只读快照，项目变化后需重新导出。

### 第三步，预览、改选与续做

```powershell
node $beat revert --id d-0001 --fork
node $beat revert --id d-0001 --fork --apply
```

第一条只读。第二条会重新展示实际影响，需要在独立交互终端输入 `revert d-0001`。若要严格复用第一次预览，给第二条加上 `--expected-revision N --expected-hash PLAN_HASH`，取自预览的 `revision` 和 `planHash`。去掉 `--fork` 会只撤回，不生成新提案。

程序按依赖找出受影响的后续决定，撤回相关事实和未完成待办，恢复仍有效的上一版。未关联的任务保留。确认期间文件、独立依据、账本或 Git 暂存区改变会使计划失效。不能自动撤销外部动作。没有完整快照时，整组停止。

使用返回的新编号继续。新节点先等待人工选择。早于本次人工改选的同目标自动授权不能悄悄覆盖它。

```powershell
node $beat decide --id d-0002
node $beat resume --id d-0002
```

`resume` 输出适合新对话的文本。它保留改选问题、当前有效选择、同范围及明确依赖的事实和未完成待办。未确认草稿、被撤销的选择与已豁免的待办不带入。它不会读取原始聊天记录、创建宿主会话或还原模型记忆。新方案的文件仍需要重新生成并登记。

## 中途退出

1. 运行 `doctor` 了解状态。若原进程异常退出，需等本机死进程的心跳过期，默认 60 秒。不要手工删除锁或回退日志。
2. 有未完事务时普通操作停止。运行 `recover`，程序先检查整组实际内容。若账本仍旧，只恢复本次已经开始替换且内容可识别的文件。若账本已提交且内容全符，则完成登记。重复运行不增加版本。
3. 出现 `PROJECT_QUARANTINED` 时保留工作区、日志、账本与快照。暂停其他写入，复制现场后人工比对版本。程序不提供“强制覆盖未知内容”。

## 验证和限制

Windows x64，Node 20.19.5 与 24.22.1 各 **115/115** 通过，零跳过。`npm run check` 检查 45 个 JavaScript 文件。

- [快照与校验](../test/artifacts.test.js)覆盖重放、范围、检查失败、证据同路径、超限、目录联接与硬链接。
- [回退与改选](../test/rollback.test.js)在临时 Git 仓库中核对未提交字节、暂存区原件、空文件、二进制、新建文件、依赖、改选后自定义及续做上下文。
- [中断恢复](../test/recovery.test.js)在 10 个执行位置强制退出测试子进程，验证重复恢复、替换后未写日志、损坏日志、未知字节、模拟磁盘写满及外部删除。未模拟真实断电或耗尽整块磁盘。
- [离线页面](../test/panel.test.js)验证导出结构和文本转义。另在本机 Chrome 以 1360 和 390 像素宽度检查筛选、节点跳转、影响预览和特殊字符。
- 仅适合本地文件系统和协作式写入。多文件替换过程中其他程序可能看到中间版本。最后一次状态检查和系统替换之间仍可能与外部进程竞争。支持文件内容、存在状态和基本模式位，未恢复所有者、时间戳、ACL 或扩展属性。
- 本轮没有实测 POSIX、跨设备挂载、文件系统损坏、宿主强制拦截或原生会话分叉。尚无自动清理历史快照的策略，用户需要关注磁盘空间。
