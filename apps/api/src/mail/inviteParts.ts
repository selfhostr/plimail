// InvitePartReader on the MailEngine: reads the `text/calendar` parts of one message. `fetchParts` is the
// engine call proposed in PR #54; until the engine has it this reads nothing, and an empty answer means
// "unknown" to the calendar, never "invalid".
import type { InvitePartReader } from '@plimail/calendar';
import type { MessageRef } from '@plimail/contract';

type PartEngine = {
  fetchParts?(ref: MessageRef, partIds: string[]): Promise<{ partId: string; data: Uint8Array }[]>;
};

export function engineInvitePartReader(engine: object): InvitePartReader {
  return {
    async fetchParts(ref, parts) {
      const out = new Map<string, Uint8Array>();
      const e = engine as PartEngine;
      if (typeof e.fetchParts !== 'function') return out;
      // The engine removes the transfer encoding already, so `encoding` is not needed here.
      for (const p of await e.fetchParts(
        ref,
        parts.map((x) => x.part),
      ))
        out.set(p.partId, p.data);
      return out;
    },
  };
}
