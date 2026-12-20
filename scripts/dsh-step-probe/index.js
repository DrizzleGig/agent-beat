// Only installed in the disposable agentbeat-steps profile. No interrupt
// switches are shipped in the product adapter or in its npm package.
import { realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function apply(ctx) {
  const root = process.env.AGENT_BEAT_STEP_TEST_ROOT;
  if (!root || resolve(root) !== process.cwd() || !basename(root).startsWith('agent-beat-dsh-steps-')) return;
  const target = exec => exec.name === 'write' && ['report.md', 'outline.md'].includes(exec.arguments?.file_path);
  const stop = (exec, phase) => {
    if (!target(exec) || phase !== process.env.AGENT_BEAT_STEP_STOP) return;
    const entry = realpathSync(fileURLToPath(import.meta.resolve('agent-beat')));
    writeFileSync(join(root, phase + '.json'), JSON.stringify({ phase, entry, pid: process.pid, callId: exec.callId }),
      { flag: 'wx' });
    process.exit(86);
  };
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next();
    if (decision?.kind === 'allow') stop(exec, 'before-write');
    return decision;
  }, true);
  ctx.on('tools/post-execute', async (exec, result, next) => {
    if (!result?.isError) stop(exec, 'after-write');
    const outcome = await next();
    if (!result?.isError) stop(exec, 'after-record');
    return outcome;
  }, true);
}
