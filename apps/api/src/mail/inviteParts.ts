// InvitePartReader on the MailEngine: reads the `text/calendar` parts of one message. The engine removes
// the transfer encoding already, so the `encoding` the calendar knows is not needed. An empty map means
// "unknown" to the calendar (message gone, server failing), never "invalid".
import type { InvitePartReader } from '@plimail/calendar';
import type { MailEngine } from '@plimail/contract';

export function engineInvitePartReader(engine: Pick<MailEngine, 'fetchParts'>): InvitePartReader {
  return {
    async fetchParts(ref, parts) {
      const out = new Map<string, Uint8Array>();
      for (const p of await engine.fetchParts(
        ref,
        parts.map((x) => x.part),
      )) {
        out.set(p.partId, p.data);
      }
      return out;
    },
  };
}
