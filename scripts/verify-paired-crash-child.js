// Child-process helper for the optional host paired crash/restart trials.
// Runs executePairedRollbackCli with the real CLI, writes the captured CLI
// output, then terminates this process before the orchestrator can mark the
// journal completed. The parent process must reconcile/adopt the pending record.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { executePairedRollbackCli } from '../src/hosts/paired-rollback-cli.js';

const input = JSON.parse(readFileSync(process.env.AGENT_BEAT_PAIRED_CRASH_INPUT, 'utf8'));

function runHostCli(command, args, { cwd, env, timeoutMs = 180000 }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => { child.kill(); rejectRun(new Error('crash-trial host CLI timed out')); }, timeoutMs);
    child.on('error', error => { clearTimeout(timer); rejectRun(error); });
    child.on('close', status => { clearTimeout(timer); resolveRun({ status, stdout, stderr }); });
  });
}

const result = await executePairedRollbackCli(input.root, {
  ...input.options,
  confirm: async () => true,
  runProcess: async (command, args, options) => {
    const output = await runHostCli(command, args, options);
    writeFileSync(input.capturedFile, JSON.stringify(output), 'utf8');
    // Simulate an abrupt orchestrator death after the real host fork call but
    // before executePairedRollbackCli gets to parse/mark the result.
    if (process.env.AGENT_BEAT_PAIRED_CRASH_MODE === 'external') {
      process.stdout.write('READY_FOR_EXTERNAL_KILL\n');
      await new Promise(() => setInterval(() => {}, 60000));
    }
    process.kill(process.pid, 'SIGKILL');
    await new Promise(() => {});
  },
});
process.stdout.write(JSON.stringify({ unexpectedResult: result }));
process.exit(2);
