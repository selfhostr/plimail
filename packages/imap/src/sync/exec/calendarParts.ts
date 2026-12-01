import type { MessageRef } from '@plimail/contract';

/** An invitation part of a new message, read from its BODYSTRUCTURE (the body is not fetched). */
export type NewCalendarPart = {
  /** IMAP part number. */
  partId: string;
  /** Content-Type `method` (REQUEST, CANCEL, REPLY…). */
  method: string | null;
  charset: string | null;
  /** Encoded size. */
  size?: number;
};

/** The new rows of one written batch of one folder that carry invitation parts. */
export type NewMessagesEvent = {
  accountId: string;
  folder: string;
  messages: Array<{ rowId: string; ref: MessageRef; calendarParts: NewCalendarPart[] }>;
};

/** Called once per written batch that holds invitations; never awaited by the sync. */
export type NewMessagesHook = (event: NewMessagesEvent) => Promise<void>;

type Node = {
  part?: string;
  type?: string;
  parameters?: Record<string, string>;
  size?: number;
  childNodes?: Node[];
};

const CALENDAR_TYPES = new Set(['text/calendar', 'application/ics']);
const MAX_DEPTH = 20;

/** The `text/calendar` and `application/ics` parts of a message, attached messages left out. */
export function calendarPartsOf(root: unknown): NewCalendarPart[] {
  const out: NewCalendarPart[] = [];
  const visit = (node: Node, depth: number) => {
    const type = (node.type ?? '').toLowerCase();
    if (type === 'message/rfc822' || depth > MAX_DEPTH) return;
    if (node.childNodes?.length) {
      for (const child of node.childNodes) visit(child, depth + 1);
      return;
    }
    if (!CALENDAR_TYPES.has(type)) return;
    const params = Object.fromEntries(
      Object.entries(node.parameters ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    );
    out.push({
      partId: node.part ?? '1',
      method: params.method ? params.method.toUpperCase() : null,
      charset: params.charset ?? null,
      ...(typeof node.size === 'number' ? { size: node.size } : {}),
    });
  };
  if (root && typeof root === 'object') visit(root as Node, 0);
  return out;
}
