import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

function* sources(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) yield* sources(path);
    else if (item.isFile() && path.endsWith('.js')) yield path;
  }
}

let count = 0;
for (const dir of ['bin', 'src', 'examples', 'scripts', 'test']) {
  for (const file of sources(dir)) {
    const check = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit', windowsHide: true });
    if (check.error) throw check.error;
    if (check.status !== 0) process.exit(check.status ?? 1);
    count++;
  }
}
console.log(`Syntax checked ${count} JavaScript files.`);
