# Phase 0 实测与差距

2026-12-14 · Windows · Node.js 24.22.1 · npm 11.19.1 · `0.1.0-alpha.0` · Git `9cc84b1`

[开发方案](development-plan.md) · [开源调研](open-source-research.md) · [原始阶段报告](phase-0-report.md)

> 本文冻结在 `9cc84b1`，用于对照修复前的行为。B5、B7、B8 与 B1 中的重复提问已有修复，详见 [0A 实施与验证](phase-0a-report.md)。复查基线实现时可用 `git show 9cc84b1:src/core/lock.js` 等只读命令。

现有 CLI 可以演示提案、选择、写入事实和查询。**暂时不宜将 `decideDecision()` 直接暴露给模型。** 当前调用方能声明回答来源，账本没有验证人是否看过当时的选项，也没有检查关联证据是否真实存在。

## 基线

在仓库根目录运行 `npm run check` 成功，`npm test` 通过 **29/29**，无跳过。前者按 [package.json](../package.json) 检查列出的 7 个入口和模块。后者包含临时项目上的 CLI 流程、文件锁、状态和哈希测试。

`codex --version` 返回 `0.177.4`，`claude --version` 返回 `2.1.327`。这里仅核对了可执行程序版本。没有安装插件、连接模型、改动用户配置或运行第三方项目。

## 新增核对结果

以下为独立临时目录中的合成数据实验。每行重新初始化，默认使用 `api`、`default` 和 [示例选项](../examples/options.json)。需要模拟写入的实验使用 `imported` 夹具，不代表真实用户选择。表中最后一列是下一轮回归测试的期望。

| 编号 | 操作 | 基线结果 | 目标行为 |
|---|---|---|---|
| B1 | 同一 scope 连续 `plan × 2 → next × 2` | revision 4，两条都为 `asked` | 默认只允许一条未决。重复 `next` 返回原卡，无新 revision |
| B2 | `plan` 后直接调用 core，传 `expectedRevision: 0`，选择 a，未传证据 | revision 2，已提交，引用 `e-1`，证据数组长度为 0 | 分开测试版本、来源、状态、证据。任一条件不满足都不落事实 |
| B3 | `plan → next` 后仅提交自定文本 | 返回 `PENDING_STRUCTURED_CHANGES`，仍为 `asked`，revision 2，文本未保存 | 单独保存经过确认的原文为 `answered`。补全并确认差分后再提交 |
| B4 | 保护范围设为 `src/**`，已有 API 提案，检查 `read notes/file` | 返回 `PENDING_DECISIONS` | 读操作和无关目录放行。另测同路径写、受保护写和多目标 patch |
| B5 | 两个 CLI 进程用同一版本 2 对同一问题分别选 a、b | 一次退出 0，一次退出 3 并报 `ALREADY_COMMITTED`。重读 revision 3，只有一条 request | 保留单次写入。不同请求争用旧版本时，落后者得到 `REVISION_CONFLICT` 或 `LOCK_TIMEOUT` |
| B6 | 同一事实先从数字 0 改到 1，再以字符串 `"1"` 为起点改到 2 | 两次提交都成功，只有 `f-0001`，值为 2，指向第二条决策 | 严格区分 JSON 类型，错误起点报 `STALE_FACT`。正确起点应保留两版来源 |
| B7 | 同一进程持锁，心跳间隔 60 秒，测试用失效阈值 20 毫秒。等 60 毫秒后再次申请 | 首个持有者未释放，第二次拿到不同 token | 不能仅因心跳延迟就抢走活跃进程的锁。另测真实进程暂停、所有者退出和两个回收者竞争 |
| B8 | 独立 CLI 在 revision 1 传入 `decide --expected-revision 0` | 退出 0，仍然提交 | CLI 解析并校验版本。对未知参数明确报错 |

B5 验证了本次竞争没有双写。B8 单独证明版本参数未生效。B7 刻意缩短阈值来触发分支，没有模拟默认 60 秒的实际停顿。

### 为什么基线测试能全部通过

- [并发 CLI 测试](../test/cli.test.js)和[锁测试](../test/lock.test.js)要求两个同 scope 的提案都成功。0B 可改用两个独立 scope，保留多进程串行化断言。
- [一次只问一个的测试](../test/decisions.test.js#L154)覆盖先问再提。B1 的顺序是先积压两个提案。基线的 `nextDecision` 在锁外找候选，已有 `asked` 时仍优先处理另一个 `proposed`。
- [决策写入](../src/core/decisions.js)默认 `source=author`，也接受 `imported` 和调用方传来的转述确认布尔值。[CLI](../src/cli/main.js) 直接转交来源。[证据校验](../src/core/schema.js#L244)允许空数组，未验证引用和原始字节。
- [事实更新](../src/core/decisions.js#L41)先转字符串比较，再覆盖原行。[账本校验](../src/core/schema.js#L400)要求所有事实都指向 `committed`。实现回退前需要区分活跃事实和历史事实的来源约束。
- [策略](../src/core/policy.js#L35)按 kind 与风险提示取较高者，现有 kind 的最低档是 medium。[gate](../src/core/policy.js#L80) 只回显工具与路径。基线 `lock.js` 对心跳过期或 PID 不活跃任一条件即判失效。
- 基线 `ledger.js` 的初始化未持写锁，写入边界没有比较调用方版本，入口还导出了底层 `writeLedgerAtomic`。这些是静态检查结果，当时未模拟并发初始化崩溃。

## 50 毫秒的预算应如何测

在同一台 Windows 机器上，使用只有默认 scope 的账本，追加指定数量的合成审计行，每行 `reason` 为 800 个 ASCII 字符。每组预热 3 次，串行调用写前检查。用 `performance.now()` 计时，按升序取第 `ceil(n × p)` 个样本，单位毫秒。

| 合成审计行 | 账本字节数 | 进程内 `gateProject` p50 / p95，50 次 | 每次新开 Node CLI p50 / p95，20 次 |
|---:|---:|---:|---:|
| 0 | 1,101 | 0.7 / 1.3 | 121.5 / 160.3 |
| 1,000 | 1,003,997 | 14.7 / 22.4 | 170.5 / 194.1 |
| 5,000 | 5,019,997 | 95.8 / 105.8 | 244.3 / 351.8 |

上表为首轮结果。直接提取下方脚本复跑时，三档进程内 p95 分别为 1.2、14.2、95.4 毫秒，新开 CLI 的 p95 分别为 110.6、139.8、218.1 毫秒。B1–B8 的行为也得到复现。

两轮中，小账本的独立进程时间都超过 50 毫秒。接近 5 MB 时，进程内重读、解析和校验也超出预算。优先测常驻 MCP 和宿主内调用，再决定是否引入只读索引。**不能跳过完整性检查来满足指标。**

本次没有测 MCP、宿主 hook、快照写盘或多进程排队。账本只有合成审计记录，实际决策和引用较多时需另测。样本量小，不能用于对外承诺性能。

<details>
<summary>在仓库根目录用 PowerShell 复测行为（B1–B8）</summary>

仅使用独立临时目录。命令针对上面的基线版本，修正后部分调用预期会被拒绝。命令中的 `imported` 仅用于验证当前版本能接受这种输入。

```powershell
@'
import * as core from './src/core/index.js'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {join, dirname, resolve, basename} from 'node:path'
import {tmpdir} from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const rootBase = resolve(tmpdir())
const base = await mkdtemp(join(rootBase,'agent-beat-review-'))
const options = JSON.parse(await readFile('examples/options.json','utf8'))
const fixture = {title:'fixture', question:'test?',kind:'api',options,actor:{host:'fixture',origin:'imported'}}
const init=async name=>{const root=join(base,name);await core.initLedger({root});return root}
const decide=async(root,id,opt={})=>core.decideDecision(root,{id,optionId:'a',source:'imported',host:'fixture',...opt})
const execFileAsync=promisify(execFile)
const run=async(root,args)=>{try{
const result=await execFileAsync(process.execPath,['bin/agent-beat.js',...args,'--root',root,'--json'])
return [0,JSON.parse(result.stdout).decision?.status??'ok']
}catch(e){return [e.code,JSON.parse(e.stdout).error?.code]}}
try {
  const q=await init('queue')
  await core.planDecision(q,fixture);await core.planDecision(q,fixture)
  await core.nextDecision(q);await core.nextDecision(q)
  const asked=await core.readLedger(q)
  console.log('two plans then two nexts', asked.decisions.map(d=>d.status),asked.revision)
  const no=await init('no-evidence')
  await core.planDecision(no,fixture)
  const res=await decide(no,'d-0001',{expectedRevision:0})
  console.log('commit from proposed with stale revision, no evidence',res.decision.status,res.decision.evidence.length,res.decision.chosen.changes[0].evidenceId,(await core.readLedger(no)).revision)
  const custom=await init('custom')
  await core.planDecision(custom,fixture);await core.nextDecision(custom)
  try { await decide(custom,'d-0001',{optionId:null,customText:'custom test'}) } catch(e){console.log('custom failed',e.code,(await core.readLedger(custom)).decisions[0].status,(await core.readLedger(custom)).revision)}
  const outside=await init('protected')
  await core.mutateLedger(outside,d=>{d.settings.protectedGlobs=['src/**']})
  await core.planDecision(outside,fixture)
  console.log('read outside globs', (await core.gateProject(outside,{tool:'read',path:'notes/file'})).code)
  const cli=await init('two-cli')
  await core.planDecision(cli,fixture);await core.nextDecision(cli)
  const race=await Promise.all(['a','b'].map(opt=>run(cli,['decide','--id','d-0001','--option',opt,'--source','imported','--host','fixture','--expected-revision','2'])))
  const final=await core.readLedger(cli)
  console.log('concurrent CLI', race, 'revision', final.revision, 'requests',final.requests.length)
  const facts=await init('fact')
  for(const [from,to] of [[0,1],['1',2]]) {
    const opts=structuredClone(options)
    Object.assign(opts[0].changes[0],{from,to})
    const {decision}=await core.planDecision(facts,{...fixture,options:opts})
    await decide(facts,decision.id)
  }
  const saved=await core.readLedger(facts)
  console.log('typed facts after 0=>1 and "1"=>2',saved.facts.map(f=>[f.id,f.value,f.sourceDecision]))
  const held=await init('lock')
  const lock=await core.acquireLock(held,{heartbeatMs:60000})
  try {
    await new Promise(resolve=>setTimeout(resolve,60))
    const second=await core.acquireLock(held,{timeoutMs:100,staleMs:20})
    console.log('two locks with live pid and aged heartbeat',lock.token!==second.token)
    await second.release()
  }catch(e){console.log('lock',e.code)} finally {await lock.release()}
  const stale=await init('stale-cli')
  await core.planDecision(stale,fixture)
  console.log('cli stale revision flag',await run(stale,['decide','--id','d-0001','--option','b','--source','imported','--host','fixture','--expected-revision','0']))
} finally {
  if (dirname(resolve(base))!==rootBase || !/^agent-beat-review-[a-zA-Z0-9]{6}$/.test(basename(base))) throw Error('unsafe temp root')
  await rm(base,{recursive:true})
}
'@ | node --input-type=module -
```

</details>

<details>
<summary>在仓库根目录用 PowerShell 复测延迟</summary>

临时目录长度会影响项目路径长度和精确字节数。

```powershell
@'
import { initLedger,mutateLedger,gateProject,ledgerPath } from './src/core/index.js'
import {mkdtemp, rm, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,dirname,resolve,basename} from 'node:path'
import {performance} from 'node:perf_hooks'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const rootBase=resolve(tmpdir()), base=await mkdtemp(join(rootBase,'agent-beat-bench-'))
async function measure(fn,n) {
  for(let i=0;i<3;i++)await fn()
  const sample=[]
  for(let i=0;i<n;i++){ const t0=performance.now();await fn();sample.push(performance.now()-t0) }
  sample.sort((a,b)=>a-b)
  return {runs:n,p50:sample[Math.ceil(n*.50)-1].toFixed(1),p95:sample[Math.ceil(n*.95)-1].toFixed(1)}
}
try{
 for(const k of [0,1000,5000]){
  const root=join(base,'run'+k)
  await initLedger({root})
  if(k>0)await mutateLedger(root, ledger=>{
    for(let i=0;i<k;i++) ledger.audit.push({id:'test-'+i,action:'verify',actor:{host:'fixture'},target:'file-test',at:'2026-12-14T00:00:00.000Z',reason:'x'.repeat(800)})
  })
  const gate=()=>gateProject(root,{tool:'write',path:'src/sample.txt'})
  let cli=()=>promisify(execFile)(process.execPath,['bin/agent-beat.js','gate','--root',root,'--tool','write','--path','src/sample.txt','--json'])
  console.log(JSON.stringify({node:process.version,os:process.platform,count:k,bytes:(await stat(ledgerPath(root))).size,gate:await measure(gate,50),cli:await measure(cli,20)}))
 }
}finally{
 if(dirname(resolve(base))!==rootBase || !/^agent-beat-bench-[a-zA-Z0-9]{6}$/.test(basename(base)))throw new Error('unexpected path')
 await rm(base,{recursive:true})
}
'@ | node --input-type=module -
```

</details>
