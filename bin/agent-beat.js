#!/usr/bin/env node
import { reportVersion } from '../src/version.js';
import { main } from '../src/cli/main.js';

const args = process.argv.slice(2);
if (!reportVersion(args, import.meta.url)) main(args)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(error?.stack ?? String(error));
    process.exitCode = 1;
  });
