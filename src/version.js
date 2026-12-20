import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Capture the version once per process, even if a running installation is
// later replaced on disk. Only an explicit local diagnostic reveals paths.
const manifest = new URL('../package.json', import.meta.url);
export const packageVersion = JSON.parse(readFileSync(manifest, 'utf8')).version;

export function reportVersion(argv, entry) {
  if (argv[0] !== '--version' || !(argv.length === 1 || (argv.length === 2 && argv[1] === '--json'))) return false;
  const result = argv.length === 1 ? packageVersion : JSON.stringify({
    ok: true, version: packageVersion, entry: fileURLToPath(entry), manifest: fileURLToPath(manifest),
  });
  process.stdout.write(result + '\n');
  return true;
}
