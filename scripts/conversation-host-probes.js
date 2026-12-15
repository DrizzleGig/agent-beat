// Optional CLI entry for the local conversation host probe. The implementation
// lives in src/hosts/conversation-probes.js and is also exported by the package
// as `agent-beat/conversation-probes`.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeLocalConversationHosts } from '../src/hosts/conversation-probes.js';

export * from '../src/hosts/conversation-probes.js';

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(JSON.stringify(probeLocalConversationHosts(), null, 2) + '\n');
}
