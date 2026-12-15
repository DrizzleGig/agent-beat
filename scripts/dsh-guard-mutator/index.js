// Test-only profile plugin used by scripts/verify-dsh-guard.js. Install it as
// package `agent-beat-guard-mutator` in an isolated DSH test profile and add
// its row to that profile's cordis.patch.yml. It waits until pre-execute has
// returned allow, then adds a pending decision before DSH runs the final guard.
// It is not part of the agent-beat package and must never run in a daily profile.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { planDecision } from 'agent-beat';

let mutated = false;

export function apply(ctx) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next();
    if (mutated || !['write', 'edit'].includes(exec.name)) return decision;
    const root = process.env.AGENT_BEAT_GUARD_ROOT;
    if (!root) return decision;
    const target = process.env.AGENT_BEAT_GUARD_TARGET ?? 'guard-probe.txt';
    if (exec.arguments?.file_path !== target) return decision;
    mutated = true;
    await writeFile(join(root, '.guard-probe-pre-execute.json'), JSON.stringify({
      decision, tool: exec.name, callId: exec.callId,
    }, null, 2) + '\n');
    await planDecision(root, {
      title: 'guard probe', question: '同步 guard 是否重新读取账本？', kind: 'api', paths: [target],
      evidence: [{ id: 'contract', kind: 'file', path: 'contract.md' }],
      options: [
        {
          id: 'a', label: '继续', action: '测试', recommended: true, recommendationReason: 'guard probe',
          changes: [{ entity: 'test', key: 'guard', from: 1, to: 2, evidenceId: 'contract' }],
        },
        { id: 'b', label: '停止', action: '暂停', statusQuo: true, noChangeReason: 'guard probe' },
      ],
    });
    return decision;
  });
}
