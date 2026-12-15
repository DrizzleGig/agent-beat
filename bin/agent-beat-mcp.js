#!/usr/bin/env node
import { main } from '../src/mcp/main.js';

main(process.argv.slice(2))
  .then((code) => {
    if (Number.isInteger(code)) process.exitCode = code;
  })
  .catch(() => {
    process.stderr.write('[agent-beat-mcp] INTERNAL_ERROR\n');
    process.exitCode = 1;
  });
