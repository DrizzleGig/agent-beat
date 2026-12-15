// Test-only DSH profile plugin used by scripts/verify-dsh-fork.js. It forks
// the live Session through the DSH 0.3 SessionData API from a real
// tools/post-execute waterfall: readonlyView().fork(childId, { at }) then
// prepare/flush/enter/announce. It records structural evidence only (no
// session message content). Install it as package `agent-beat-fork-probe` in
// an isolated DSH test profile and add its row to that profile's
// cordis.patch.yml. It is not part of the product bundle.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

let done = false;

export function apply(ctx) {
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (done) return decision;
    const root = process.env.AGENT_BEAT_FORK_ROOT;
    if (!root) return decision;
    const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : undefined;
    const source = exec.agent?.session;
    if (!sessions || !source) return decision;
    done = true;
    let info;
    try {
      const parentEvents = await source.readEvents();
      const parentSeq = source.seq;
      const lastEvent = parentEvents.at(-1);
      if (!lastEvent) throw new Error('source has no events to fork');
      const boundary = lastEvent.seq;
      const childData = await source.readonlyView().fork(`session-${randomUUID()}`, { at: boundary });
      const child = sessions.prepare(childData, { mode: 'create' });
      await childData.flush();
      sessions.enter(child);
      sessions.announce(child);
      const events = await child.readEvents();
      info = {
        ok: true,
        parent: {
          id: source.id,
          seqAtFork: parentSeq,
          lastEventType: lastEvent.type,
          lastEventSeq: lastEvent.seq,
        },
        child: {
          id: child.id,
          seq: child.seq,
          isSeeded: child.header.isSeeded,
          inheritedEventCount: child.inheritedEventCount,
          parentSession: child.header.parentSession ?? null,
          ownEvents: events
            .filter(event => event.seq >= child.inheritedEventCount)
            .map(event => ({
              seq: event.seq, type: event.type,
              ...(event.type === 'session/end-seed' ? { inherited: event.data?.inherited === true } : {}),
            })),
          liveLookup: sessions.get(child.id)?.id === child.id,
        },
      };
    } catch (error) {
      info = {
        ok: false,
        error: { name: error?.name, code: error?.code, message: error?.message },
      };
    }
    await writeFile(join(root, '.fork-probe.json'), JSON.stringify(info, null, 2) + '\n');
    return decision;
  });
}
