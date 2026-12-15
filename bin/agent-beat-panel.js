#!/usr/bin/env node
import { main } from '../src/panel/main.js';

main(process.argv.slice(2))
  .then((code) => {
    if (Number.isInteger(code)) process.exitCode = code;
  })
  .catch(() => {
    process.stderr.write('[agent-beat-panel] INTERNAL_ERROR\n');
    process.exitCode = 1;
  });
