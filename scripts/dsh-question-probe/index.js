// Test-only DSH profile plugin used by scripts/verify-dsh-question.js. It calls
// the live userQuestions service from a real tools/post-execute waterfall and
// records whether a short foreground question receives an answer or goes
// pending. No answer text or session message content is written. Install it as
// package `agent-beat-question-probe` in an isolated DSH test profile and add
// its row to that profile's cordis.patch.yml. It is not part of the product.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

let done = false;

export function apply(ctx) {
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (done) return decision;
    const root = process.env.AGENT_BEAT_QUESTION_ROOT;
    if (!root) return decision;
    done = true;
    let info;
    const agentPresent = Boolean(exec.agent);
    const callIdPresent = Boolean(exec.callId);
    try {
      const service = typeof ctx.get === 'function' ? ctx.get('userQuestions') : undefined;
      if (!service || typeof service.askTimed !== 'function') {
        info = {
          ok: false, tool: exec.name, agentPresent, callIdPresent,
          error: { code: 'USER_QUESTIONS_UNAVAILABLE' },
        };
      } else {
        const timeout = Number(process.env.AGENT_BEAT_QUESTION_TIMEOUT_MS ?? 300);
        const timeoutMs = Number.isSafeInteger(timeout) && timeout > 0 ? timeout : 300;
        const started = Date.now();
        try {
          const answer = await service.askTimed({
            agent: exec.agent,
            questions: [{
              id: 'confirm',
              header: 'agent-beat probe',
              question: 'Can this DSH client receive a human confirmation?',
              options: [{ label: 'Confirm probe' }, { label: 'Reject probe' }],
              multiSelect: false,
            }],
          }, exec.callId, timeoutMs);
          info = {
            ok: true,
            tool: exec.name,
            agentPresent,
            callIdPresent,
            timeoutMs,
            elapsedMs: Date.now() - started,
            pending: answer?.pending === true,
            answerCount: Array.isArray(answer?.answers) ? answer.answers.length : 0,
            answers: Array.isArray(answer?.answers)
              ? answer.answers.map(item => ({ id: item.id, selected: item.selected }))
              : [],
          };
        } catch (error) {
          info = {
            ok: false, tool: exec.name, agentPresent, callIdPresent,
            elapsedMs: Date.now() - started,
            error: { name: error?.name, code: error?.code, message: error?.message },
          };
        }
      }
    } catch (error) {
      info = {
        ok: false, tool: exec.name, agentPresent, callIdPresent,
        error: { name: error?.name, code: error?.code, message: error?.message },
      };
    }
    await writeFile(join(root, '.question-probe.json'), JSON.stringify(info, null, 2) + '\n');
    return decision;
  });
}
