#!/usr/bin/env node
import { reportVersion } from '../src/version.js';
import { main } from '../src/panel/main.js';

const args = process.argv.slice(2);
if (!reportVersion(args, import.meta.url)) main(args)
  .then((code) => {
    if (Number.isInteger(code)) process.exitCode = code;
  })
  .catch(() => {
    process.stderr.write('[agent-beat-panel] INTERNAL_ERROR\n');
    process.exitCode = 1;
  });
