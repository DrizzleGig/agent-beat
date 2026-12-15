# agent-beat · 本地自动选择与人工复核

2026-12-14 · 0B 和本地 1A · 账本 schema v2

[开发方案](development-plan.md) · [决策树设计](decision-tree.md) · [升级决策](adr/0004-decision-receipts.md) · [CLI 用法](../README.md)

agent-beat 是独立开源项目。项目灵感来自 novel-beat，开发和运行均不需要对方的安装目录、代码或账本。本文提到的 v1 和 v2 都是 agent-beat 自身的数据格式。

## 先试一次

在独立终端进入仓库根目录。两项演示都在新建的临时项目中运行，正常结束后清理示例。驱动升级只用于解释选择，不会安装依赖或修改业务文件。

```powershell
npm run demo:auto
npm run demo
```

第一项会展示授权范围。输入 `auto` 后，示例会记录“采用 v5”并保留“暂缓”备选。终端能从 `f-0001` 反查到 `d-0001`，再看到推荐理由、实际选择和 `g-0001` 授权。第二项可用数字选备选、`C` 自定、`X` 取消，或回车暂缓。选择后再次输入 `yes` 才保存。

## 现有项目里的工作流

| 目的 | 做法 |
|---|---|
| 授予有限自动选择 | 在本地终端运行 `auto --kind dependency --paths '["package.json"]' --entity repo.dependency --key db-driver`，核对项目、任务、文件和事实键 |
| 查看或关闭 | `status --json` 看剩余次数与到期时间，`auto --off` 立即撤销本任务的授权 |
| 提案 | `plan` 传入 [选项](../examples/options.json)、[依据](../examples/evidence.json)和目标文件。项目应有真实依据，示例要求项目内的 `requirements.txt` 含“新功能需要 v5” |
| 预览或转述 | `next --json` 创建或复用请求。`decide --id d-0001 --option a` 只保存建议。命令行参数不能代替人工确认 |
| 自定 | `decide --id d-0001` 选 `C`，保存原文。用 `decide --id d-0001 --changes changes.json` 补上[结构化变化](../examples/changes.json)，再回到独立终端选择 `D` 复核。不认可差分时可重新自定 |
| 反查 | `history --entity repo.dependency --key db-driver` 看不同版本，`show --id d-0001 --json` 查询该决定的候选、原文、请求、事实、待办和审计 |
| 复核依据 | `verify --id d-0001` 检查原始输入。完成代码修改后仍需独立验证产物 |
| 预览升级 | `migrate --json` 只读展示版本、哈希、缺口和冲突。显式执行 `migrate --apply --expected-revision N --expected-hash HASH` 后保留 `ledger.v1.original.json`。旧记录标为 `legacy`，不会转成新授权 |

### 自动与人工如何分工

[授权匹配](../src/core/delegations.js)只处理之后创建的提案。当前默认每份授权 **30 分钟或 5 次自动选择**，先到为止。每个范围同时一份，重新授权会替换旧授权。适用类型为 `dependency / architecture / scope / content / other`。项目、任务范围、类型、整组文件、事实键、起点和有效期都要匹配。需要唯一推荐、推荐理由和可复核的依据。推荐项带额外义务、其他范围正在阻断同一目标或风险升高时留给人处理。

[决策核心](../src/core/decisions.js)在一次受锁写入中保存自动选择、授权引用、事实版本和审计。自动回执使用 `origin=policy`，不伪造 `askedAt` 或人工回答。用户撤销授权不会改写已发生的选择。

[人工复核](../src/core/requests.js)使用默认 15 分钟的请求。展示期间不持锁。提交前重查项目、范围、问题、选项顺序、证据、差分、请求 ID、有效期和版本。拒绝旧参数 `--confirm-relayed` 与 `--source author/imported`。转述的原文和差分保留来源，人工确认另记 `confirmedBy=local-terminal`。能控制同一账户终端或文件的程序仍可绕过协议。

### 证据与目标

[证据检查](../src/core/evidence.js)只读取项目内的普通文件，每份上限 10 MiB。路径解析拒绝越界、符号链接、Windows 目录联接和内部元数据。每项证据有唯一 ID，引用须在当前决策内解析。提案时计算原始字节的 SHA-256 和长度，人工提交前重新核验。已知敏感文件名会被拒绝，普通文件的内容仍需自行确认适合记录。

```json
[
  { "id": "e-1", "kind": "file", "path": "requirements.txt", "quote": "新功能需要 v5" },
  { "id": "e-2", "kind": "command", "command": "node-check", "path": "src/api.mjs" },
  { "id": "e-3", "kind": "test", "test": "json-equals", "path": "state.json", "keys": ["api", "version"], "expected": 1 }
]
```

`quote` 必须逐字匹配，`offset` 按字节计算。未指定位置时取首次匹配。`node-check` 用固定参数检查模块语法，不运行源码。`json-equals` 核对 JSON 标量和类型。当前不支持运行任意命令、接受外部自报的测试结果或核实引文的语义正确性。

[路径与风险判定](policy.md)对明确声明的整组操作返回一个结论。读取和无关的低风险写入可以继续。涉及未决目标、未授权删除、移动、敏感文件或不可逆动作时，返回具体拒绝原因。只要宿主没有执行判定，进程仍可以自行修改文件。

## 验证记录

- Windows x64 上，Node 20.19.5 与 24.22.1 各通过 **80/80** 项测试，无跳过。`npm run check` 检查 31 个 JavaScript 文件。依赖仍为零。
- [人工路径](../test/decisions.test.js)覆盖改选、暂缓、取消、原文重读、草稿补充、回执失效、重放和多事实提交失败。8 个独立进程通过测试通道同时确认同一版请求，1 个成功，7 个冲突。独立终端实测了选非推荐项及自定后补差分。
- [自动路径](../test/auto.test.js)覆盖授权边界、重新授权、撤销、到期、次数、跨范围与高风险回退到人工。实测了 `npm run demo:auto` 的授权和结果反查。
- [证据与路径](../test/evidence.test.js)覆盖引文错位、原文漂移、无效语法、数值与字符串、危险路径、多目标 patch 和跨范围等待。[升级](../test/migration.test.js)覆盖只读预览、哈希错误、版本冲突和原件保护。

## 仍待实现

本轮交付为本地 CLI。当前能追溯一条路线的事实历史，尚不能从已提交的选择另开分支，也没有图形决策树、宿主对话回退、文件快照或强制拦截。通用操作 ID 去重、MCP、宿主授权和 POSIX 环境验证仍待完成。下一阶段先验证单文件写前快照和写后漂移，再接多文件恢复。
