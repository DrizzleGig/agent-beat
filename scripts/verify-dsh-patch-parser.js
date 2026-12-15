// Optional differential check: run the shared target parser and the installed
// DSH fs-patch parser over the same cases using DSH's Electron Node runtime.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (!process.env.DSH_INSTALL_DIR || !process.env.DSH_NODE_EXECUTABLE) {
  process.stderr.write('Set DSH_INSTALL_DIR and DSH_NODE_EXECUTABLE for the DSH parser comparison.\n');
  process.exit(2);
}
const worker = fileURLToPath(new URL('./dsh-parser-compare.mjs', import.meta.url));
const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, [worker], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  encoding: 'utf8',
  timeout: 60000,
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
process.exitCode = result.status ?? 1;
