// Calendar invitations in a message's structure (iMIP, RFC 6047). Kept apart from the parser so the
// mail engine can use it on a body structure it has without the content.
// Sync has the structure but not the content, so this only finds where an invitation may be: the
// text/calendar part an iMIP message carries, else an application/ics file. The content is read and
// parsed later (mailInvites.ts). An invitation is a few kilobytes; a bigger part is a calendar
// export, not one, and is never fetched to find out.
//
// Ported from the old backend's services/inviteParts.js (written by laupernoe).

export const MAX_INVITE_PART_BYTES = 256 * 1024;
export const MAX_INVITE_PARTS = 2;

/** One node of an IMAP BODYSTRUCTURE, as imapflow gives it. */
export type StructureNode = {
  part?: string;
  type?: string;
  encoding?: string;
  size?: number | string;
  parameters?: Record<string, string | undefined>;
  childNodes?: StructureNode[];
};

/** Where an invitation may be in a message: the shape stored in `mail_invites.parts`. */
export type InvitePart = {
  part: string;
  type: 'text/calendar' | 'application/ics';
  encoding: string;
  charset: string;
  method: string | null;
};

export function detectInviteParts(structure: StructureNode | null | undefined): InvitePart[] | null {
  if (!structure) return null;
  const found: InvitePart[] = [];
  const visit = (node: StructureNode | undefined): void => {
    if (!node || found.length >= MAX_INVITE_PARTS) return;
    if (node.childNodes?.length) {
      for (const child of node.childNodes) visit(child);
      return;
    }
    const type = (node.type || '').toLowerCase();
    if (type !== 'text/calendar' && type !== 'application/ics') return;
    const size = Number(node.size);
    if (Number.isFinite(size) && size > MAX_INVITE_PART_BYTES) return;
    found.push({
      part: node.part || '1',
      type,
      encoding: (node.encoding || '7bit').toLowerCase(),
      charset: (node.parameters?.charset || 'utf-8').toLowerCase(),
      method: String(node.parameters?.method || '').toUpperCase() || null,
    });
  };
  visit(structure);
  // The text/calendar part first: the .ics beside it is usually the same object.
  const rank = (p: InvitePart) => (p.type === 'text/calendar' ? 0 : 1);
  found.sort((a, b) => rank(a) - rank(b));
  return found.length ? found : null;
}
