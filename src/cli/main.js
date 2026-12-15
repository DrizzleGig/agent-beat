import { AgentBeatError } from '../core/errors.js';
import { parseArgv } from './args.js';
import { runCommand } from './commands.js';
import { EXIT, emitJson, errorExitCode, printHelp } from './io.js';

export async function main(argv) {
  try {
    const { command, flags } = parseArgv(argv);
    if (flags.help || command === 'help') {
      printHelp();
      return EXIT.ok;
    }
    return await runCommand(command, flags);
  } catch (error) {
    const code = error instanceof AgentBeatError ? error.code : 'UNEXPECTED';
    const message = error instanceof Error ? error.message : String(error);
    if (argv.some(arg => ['--json', '--json=1', '--json=true'].includes(arg))) {
      emitJson({
        ok: false,
        error: {
          code,
          message,
          details: error instanceof AgentBeatError ? error.details ?? null : null,
        },
      });
    } else {
      process.stderr.write(`[${code}] ${message}\n`);
    }
    return errorExitCode(code);
  }
}
