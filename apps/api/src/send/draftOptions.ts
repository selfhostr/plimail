// The send options a saved draft keeps (specs/api/mail-send.md#mailsendsavedraft): the priority and the read
// receipt request live in the draft's own headers, written as a send writes them (X-Priority, Importance,
// Disposition-Notification-To), so reopening it reads them back from the mail server. No column holds them.
import { parseHeaderBlock } from '../autoreply/rules.ts';

export type DraftOptions = { priority: 'high' | 'normal' | 'low'; readReceipt: boolean };

function priorityOf(h: Map<string, string[]>): DraftOptions['priority'] {
  // X-Priority first (1-2 high, 4-5 low), then Importance, then the RFC 2156 Priority field.
  const x = /^\s*([1-5])/.exec(h.get('x-priority')?.[0] ?? '')?.[1];
  if (x) return x < '3' ? 'high' : x > '3' ? 'low' : 'normal';
  const importance = (h.get('importance')?.[0] ?? '').trim().toLowerCase();
  if (importance === 'high' || importance === 'low') return importance;
  const priority = (h.get('priority')?.[0] ?? '').trim().toLowerCase();
  if (priority === 'urgent') return 'high';
  if (priority === 'non-urgent') return 'low';
  return 'normal';
}

/** The priority and the read receipt request of a raw header block. Never throws. */
export function draftOptionsFromHeaders(block: Uint8Array | string): DraftOptions {
  const h = parseHeaderBlock(block);
  return {
    priority: priorityOf(h),
    readReceipt: (h.get('disposition-notification-to') ?? []).some((v) => v.trim() !== ''),
  };
}
