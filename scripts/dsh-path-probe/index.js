// Test-only DSH profile plugin used by scripts/verify-dsh-path-safety.js. After
// the first tool call it moves the Session working directory to the existing
// directory named by AGENT_BEAT_PATH_SUBDIR. The verifier then deletes that
// directory before the next tool call, exercising workingDirectory.ensure().
// It writes only structural marker data into the temporary project.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

let applied = false;

export function apply(ctx) {
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (applied) return decision;
    const root = process.env.AGENT_BEAT_PATH_ROOT;
    const subdir = process.env.AGENT_BEAT_PATH_SUBDIR;
    if (!root || !subdir || !exec.agent?.session) return decision;
    applied = true;
    try {
      const directory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined;
      if (!directory || typeof directory.set !== 'function') throw new Error('workingDirectory service unavailable');
      const cwd = await directory.set(exec.agent, subdir);
      await writeFile(join(root, '.path-probe.json'), JSON.stringify({ ok: true, cwd }, null, 2) + '\n');
    } catch (error) {
      await writeFile(join(root, '.path-probe.json'), JSON.stringify({
        ok: false, error: { name: error?.name, code: error?.code, message: error?.message },
      }, null, 2) + '\n').catch(() => {});
    }
    return decision;
  });
}
