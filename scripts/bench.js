// Local latency measurements for the Phase 1C report. Creates disposable
// projects only. Full ledger verification runs on every call; there is no
// cached authorization or index.
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { cpus, release, totalmem, arch, platform } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import {
  artifactOperation, computeLedgerHash, gateProject, initLedger, ledgerPath, planDecision, readLedger, validateLedger,
} from '../src/core/index.js';
import { reviewDecision } from '../src/core/requests.js';

const CLI_BIN = fileURLToPath(new URL('../bin/agent-beat.js', import.meta.url));
const MCP_BIN = fileURLToPath(new URL('../bin/agent-beat-mcp.js', import.meta.url));
const CLI_SAMPLES = 20;
const CORE_SAMPLES = 30;
const MCP_SAMPLES = 30;

function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

function round(value) {
  return value == null ? null : Math.round(value * 1000) / 1000;
}

function summarize(times, { timeouts = 0, errors = 0 } = {}) {
  const sorted = [...times].sort((a, b) => a - b);
  return {
    n: times.length,
    p50: round(percentile(sorted, 0.5)),
    p95: round(percentile(sorted, 0.95)),
    max: sorted.length ? round(sorted.at(-1)) : null,
    mean: times.length ? round(times.reduce((a, b) => a + b, 0) / times.length) : null,
    over50ms: times.filter(value => value > 50).length,
    timeouts,
    errors,
  };
}

function withTimeout(fn, ms = 10_000) {
  let timer;
  return Promise.race([
    Promise.resolve().then(fn),
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('benchmark timeout');
        error.code = 'BENCH_TIMEOUT';
        reject(error);
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function measure(fn, count) {
  const times = [];
  let timeouts = 0;
  let errors = 0;
  for (let index = 0; index < count; index += 1) {
    const started = performance.now();
    try {
      await withTimeout(fn);
      times.push(performance.now() - started);
    } catch (error) {
      if (error?.code === 'BENCH_TIMEOUT') timeouts += 1;
      else errors += 1;
    }
  }
  return summarize(times, { timeouts, errors });
}

async function paddedProject(targetBytes, tag) {
  const root = await mkdtemp(join(tmpdir(), `agent-beat-bench-${tag}-`));
  await initLedger({ root });
  const file = ledgerPath(root);
  const base = await readFile(file, 'utf8');
  if (Buffer.byteLength(base) < targetBytes) {
    const ledger = JSON.parse(base);
    const before = Buffer.byteLength(base);
    const entry = {
      id: `au-bench-${tag}`, at: new Date().toISOString(),
      actor: { host: 'bench', agentId: null }, action: 'bench', target: 'bench', reason: '',
    };
    ledger.audit.push(entry);
    const withEmpty = Buffer.byteLength(`${JSON.stringify(ledger, null, 2)}\n`);
    const need = targetBytes - before - (withEmpty - before);
    entry.reason = 'x'.repeat(Math.max(0, need));
    ledger.integrity.ledgerHash = computeLedgerHash(ledger);
    validateLedger(ledger);
    await writeFile(file, `${JSON.stringify(ledger, null, 2)}\n`);
  }
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'src', 'app.js'), 'export const value = 1;\n');
  await readLedger(root);
  return { root, bytes: (await stat(file)).size };
}

async function startMcp(root) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_BIN, '--root', root],
    stderr: 'pipe',
  });
  transport.stderr?.resume();
  const client = new Client({ name: 'agent-beat-bench', version: '1.0.0' });
  await client.connect(transport);
  return { client, close: async () => client.close().catch(() => {}) };
}

async function measureMcpGate(client, count) {
  const times = [];
  let timeouts = 0;
  let errors = 0;
  for (let index = 0; index < count; index += 1) {
    const started = performance.now();
    try {
      const result = await withTimeout(() => client.callTool({
        name: 'beat_gate', arguments: { tool: 'write', path: 'src/app.js' },
      }));
      const elapsed = performance.now() - started;
      if (result.isError) {
        errors += 1;
        continue;
      }
      const payload = JSON.parse(result.content.find(item => item.type === 'text').text);
      if (payload.allowed !== true) {
        errors += 1;
        continue;
      }
      times.push(elapsed);
    } catch (error) {
      if (error?.code === 'BENCH_TIMEOUT') timeouts += 1;
      else errors += 1;
    }
  }
  return summarize(times, { timeouts, errors });
}

function measureCli(args, cwd, count) {
  const times = [];
  let timeouts = 0;
  let errors = 0;
  for (let index = 0; index < count; index += 1) {
    const started = performance.now();
    const result = spawnSync(process.execPath, [CLI_BIN, ...args, '--json'], {
      cwd, encoding: 'utf8', timeout: 10_000,
    });
    const elapsed = performance.now() - started;
    if (result.error?.code === 'ETIMEDOUT' || result.signal) {
      timeouts += 1;
    } else if (result.status !== 0) {
      errors += 1;
    } else {
      const payload = JSON.parse(result.stdout);
      if (payload.allowed !== true) errors += 1;
      else times.push(elapsed);
    }
  }
  return summarize(times, { timeouts, errors });
}

async function snapshotSample(bytes) {
  const root = await mkdtemp(join(tmpdir(), 'agent-beat-bench-snapshot-'));
  try {
    await initLedger({ root });
    await writeFile(join(root, 'contract.md'), '支持 v2');
    await writeFile(join(root, 'blob.bin'), Buffer.alloc(bytes, 0x61));
    const { decision } = await planDecision(root, {
      title: '快照测量', question: '写入吗？', kind: 'other', paths: ['blob.bin'],
      evidence: [{ id: 'doc', kind: 'file', path: 'contract.md' }],
      options: [
        { id: 'a', label: '写入', action: '写入文件', recommended: true, recommendationReason: '测量',
          changes: [{ entity: 'bench', key: 'blob', from: 0, to: 1, evidenceId: 'doc' }] },
        { id: 'b', label: '不写', action: '保留', statusQuo: true, noChangeReason: '测量' },
      ],
    });
    await reviewDecision(root, { id: decision.id }, {
      present() {}, choose: () => ({ type: 'option', optionId: 'a' }),
    });
    const started = performance.now();
    await artifactOperation(root, { id: decision.id, operationId: 'bench-snapshot', phase: 'prepare' });
    return performance.now() - started;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function measureSnapshots(bytes, count, tag) {
  const times = [];
  let timeouts = 0;
  let errors = 0;
  for (let index = 0; index < count; index += 1) {
    const started = performance.now();
    try {
      await withTimeout(() => snapshotSample(bytes), 30_000);
      times.push(performance.now() - started);
    } catch (error) {
      if (error?.code === 'BENCH_TIMEOUT') timeouts += 1;
      else errors += 1;
    }
  }
  return { bytes, tag, ...summarize(times, { timeouts, errors }) };
}

async function main() {
  const environment = {
    node: process.version,
    platform: platform(),
    release: release(),
    arch: arch(),
    cpu: cpus()[0]?.model ?? 'unknown',
    cpus: cpus().length,
    totalMemory: totalmem(),
  };
  const sizes = [];
  for (const [tag, target] of [['1kb', 1024], ['1mb', 1024 * 1024], ['5mb', 5 * 1024 * 1024]]) {
    const project = await paddedProject(target, tag);
    try {
      const gateCore = async () => {
        const verdict = await gateProject(project.root, { tool: 'write', path: 'src/app.js' });
        if (verdict.allowed !== true) throw new Error(`bench gate denied: ${verdict.code}`);
      };
      await gateCore();
      const core = await measure(gateCore, CORE_SAMPLES);
      const server = await startMcp(project.root);
      try {
        await server.client.callTool({
          name: 'beat_gate', arguments: { tool: 'write', path: 'src/app.js' },
        });
        const mcp = await measureMcpGate(server.client, MCP_SAMPLES);
        const cliArgs = ['gate', '--tool', 'write', '--path', 'src/app.js'];
        spawnSync(process.execPath, [CLI_BIN, ...cliArgs, '--json'], { cwd: project.root, encoding: 'utf8' });
        const cli = measureCli(cliArgs, project.root, CLI_SAMPLES);
        sizes.push({
          tag, targetBytes: target, actualBytes: project.bytes, ledgerKb: round(project.bytes / 1024),
          core, mcpResident: mcp, cliOneShot: cli,
        });
      } finally {
        await server.close();
      }
    } finally {
      await rm(project.root, { recursive: true, force: true });
    }
  }
  const snapshots = [
    await measureSnapshots(1024 * 1024, 10, '1 MiB file, prepare'),
    await measureSnapshots(5 * 1024 * 1024, 5, '5 MiB file, prepare'),
  ];
  process.stdout.write(`${JSON.stringify({
    tool: 'beat_gate', targetMs: 50,
    environment, samples: { core: CORE_SAMPLES, mcpResident: MCP_SAMPLES, cliOneShot: CLI_SAMPLES },
    ledgerSizes: sizes, snapshots,
  }, null, 2)}\n`);
}

main().catch(error => {
  process.stderr.write(`bench failed: ${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
