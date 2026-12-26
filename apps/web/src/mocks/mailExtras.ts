// MSW handlers for the mail screen's bulk actions, folders, snooze, original, unsubscribe, preferences,
// attachments and scheduled sends, on the in-memory mailbox of `mailFixtures.ts`.

import { route as contractRoute, type RouteId } from '@plimail/client';
import type { MailFolder, ScheduledMessage } from '@plimail/contract';
import { HttpResponse, http } from 'msw';
import type { z } from 'zod';
import { uuid } from '../app/uuid.ts';
import * as fx from './fixtures.ts';
import * as mail from './mailFixtures.ts';
import { echoFlags } from './onboardingMock.ts';
import { previewFile } from './previewFixtures.ts';

type In<S extends z.ZodType> = z.input<S>;

function path(id: RouteId): string {
  return `*${contractRoute(id).path}`;
}

const notFound = () => HttpResponse.json({ error: 'Message not found' }, { status: 404 });

const extras = {
  folders: new Map<string, In<typeof MailFolder>[]>(),
  scheduled: [] as In<typeof ScheduledMessage>[],
};

function foldersOf(accountId: string): In<typeof MailFolder>[] {
  let list = extras.folders.get(accountId);
  if (!list) {
    list = (fx.folders[accountId] ?? []).map((f) => ({ ...f }));
    extras.folders.set(accountId, list);
  }
  return list;
}

/** A few scheduled sends: one waiting, one failed, one cancelled and restorable. */
function seedScheduled(now: Date): In<typeof ScheduledMessage>[] {
  const account = fx.accounts[1]?.id ?? '';
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();
  const base = {
    accountId: account,
    dueAt: at(60),
    timeZone: null,
    version: 1,
    attempts: 0,
    restoreUntil: null,
    sendingNow: false,
    sentAt: null,
    sentLate: null,
    pauseReason: null,
    failureCode: null,
    failureDetail: null,
    result: null,
  };
  const summary = (subject: string, to: string) => ({
    subject,
    to: [to],
    ccCount: 0,
    bccCount: 0,
    snippet: '',
    attachmentCount: 0,
  });
  return [
    {
      ...base,
      id: fx.id(8001),
      status: 'scheduled',
      sendAt: at(60 * 18),
      summary: summary('Point shadow run', 'mathieu@selfhostr.test'),
    },
    {
      ...base,
      id: fx.id(8002),
      status: 'failed',
      sendAt: at(-30),
      attempts: 3,
      failureCode: 'smtp_rejected',
      failureDetail: '550 Mailbox unavailable',
      summary: summary('Facture novembre', 'compta@example.test'),
    },
  ];
}

let seeded = false;
const undoTokens = new Map<string, In<typeof ScheduledMessage>>();

export function resetMailExtras() {
  extras.folders.clear();
  extras.scheduled = [];
  seeded = false;
  undoTokens.clear();
}

export function scheduled(): In<typeof ScheduledMessage>[] {
  if (!seeded) {
    extras.scheduled = seedScheduled(new Date());
    seeded = true;
  }
  return extras.scheduled;
}

async function json<T>(request: Request): Promise<T> {
  return (await request.json()) as T;
}

export const mailExtraHandlers = [
  // No message of the mock mailbox asks for a read receipt.
  http.get(path('mailSend.getReadReceipt'), () => HttpResponse.json({ status: 'none', mode: 'ask' })),
  http.get(path('mail.listFolders'), ({ params }) => HttpResponse.json(foldersOf(String(params.id)))),
  http.post(path('mail.bulkRead'), async ({ request }) => {
    const { ids, read } = await json<{ ids: string[]; read: boolean }>(request);
    const updated = ids.filter((id) => mail.findMail(id));
    for (const id of updated) mail.setRead(id, read);
    echoFlags(updated, { is_read: read }, false, (m) => mail.findMail(m)?.account.id);
    return HttpResponse.json({ ok: true, updated });
  }),
  http.post(path('mail.bulkStar'), async ({ request }) => {
    const { ids, starred } = await json<{ ids: string[]; starred: boolean }>(request);
    const updated = ids.filter((id) => mail.findMail(id));
    for (const id of updated) mail.setStarred(id, starred);
    echoFlags(updated, { is_starred: starred }, false, (m) => mail.findMail(m)?.account.id);
    return HttpResponse.json({ ok: true, updated });
  }),
  http.post(path('mail.bulkDelete'), async ({ request }) => {
    const { ids } = await json<{ ids: string[] }>(request);
    const deleted = ids.filter((id) => mail.findMail(id));
    for (const id of deleted) mail.removeMail(id);
    const failed = ids.filter((id) => !deleted.includes(id)).map((id) => ({ id, reason: 'not_found' }));
    return HttpResponse.json({ ok: true, deleted, failed });
  }),
  http.post(path('mail.bulkMove'), async ({ request }) => {
    const { ids, folder } = await json<{ ids: string[]; folder: string }>(request);
    const moved = ids.filter((id) => {
      const m = mail.findMail(id);
      return m && foldersOf(m.account.id).some((f) => f.path === folder);
    });
    for (const id of moved) mail.moveMail(id, folder);
    return HttpResponse.json({ ok: true, moved });
  }),
  http.post(path('mail.bulkMoveToAccount'), async ({ request }) => {
    const { ids, accountId, folder } = await json<{ ids: string[]; accountId: string; folder: string }>(
      request,
    );
    if (!fx.accounts.some((a) => a.id === accountId))
      return HttpResponse.json({ error: 'Account not found' }, { status: 404 });
    if (!foldersOf(accountId).some((f) => f.path === folder))
      return HttpResponse.json({ error: 'Invalid destination folder' }, { status: 400 });
    const moved: string[] = [];
    const failed: { id: string; reason: string }[] = [];
    for (const id of ids) {
      const m = mail.findMail(id);
      if (!m) failed.push({ id, reason: 'not_found' });
      else if (m.account.id === accountId) failed.push({ id, reason: 'same_account' });
      else if (mail.moveMailToAccount(id, accountId, folder)) moved.push(id);
      else failed.push({ id, reason: 'append_failed' });
    }
    return HttpResponse.json({ ok: true, moved, failed });
  }),
  http.post(path('mail.snooze'), async ({ params, request }) => {
    const id = String(params.id);
    if (!mail.findMail(id)) return notFound();
    const { until } = await json<{ until: string }>(request);
    mail.snoozeMail(id, until);
    return HttpResponse.json({ ok: true });
  }),
  http.post(path('mail.unsnooze'), ({ params }) => {
    const id = String(params.id);
    if (!mail.unsnoozeMail(id))
      return HttpResponse.json({ error: 'Message is not snoozed' }, { status: 404 });
    return HttpResponse.json({ ok: true, restored: 1 });
  }),
  http.post(path('mail.createFolder'), async ({ request }) => {
    const { accountId, name, parentPath } = await json<{
      accountId: string;
      name: string;
      parentPath?: string | null;
    }>(request);
    const list = foldersOf(accountId);
    const full = parentPath ? `${parentPath}/${name.trim()}` : name.trim();
    if (!list.some((f) => f.path === full)) {
      list.push({
        ...(list[0] as In<typeof MailFolder>),
        id: uuid(),
        path: full,
        name: full.split('/').at(-1) ?? full,
        special_use: null,
        total_count: 0,
        unread_count: 0,
        cached_total_count: 0,
        cached_unread_count: 0,
      });
    }
    return HttpResponse.json({ ok: true, path: full });
  }),
  http.post(path('mail.renameFolder'), async ({ request }) => {
    const { accountId, oldPath, newName } = await json<{
      accountId: string;
      oldPath: string;
      newName: string;
    }>(request);
    const folder = foldersOf(accountId).find((f) => f.path === oldPath);
    if (!folder) return HttpResponse.json({ error: 'Failed to rename folder' }, { status: 500 });
    const newPath = [...oldPath.split('/').slice(0, -1), newName].join('/');
    folder.path = newPath;
    folder.name = newName;
    return HttpResponse.json({ ok: true, newPath });
  }),
  // As the server: one RENAME that takes the subfolders along, refused for special folders, into itself,
  // or onto a name already there (packages/imap, apps/api mail/folders.ts).
  http.post(path('mail.moveFolder'), async ({ request }) => {
    const {
      accountId,
      path: from,
      parentPath,
    } = await json<{
      accountId: string;
      path: string;
      parentPath: string | null;
    }>(request);
    const list = foldersOf(accountId);
    const refuse = (status: number, code: string, error: string) =>
      HttpResponse.json({ error, code }, { status });
    const source = list.find((f) => f.path === from);
    if (!source) return refuse(404, 'not_found', 'Folder not found');
    if (parentPath !== null && !list.some((f) => f.path === parentPath))
      return refuse(404, 'not_found', 'Destination folder not found');
    const under = (p: string, of: string) => p === of || p.startsWith(`${of}/`);
    if (list.some((f) => under(f.path, from) && (f.special_use || f.path.toUpperCase() === 'INBOX')))
      return refuse(400, 'protected', 'This folder cannot be moved');
    if (parentPath !== null && under(parentPath, from))
      return refuse(400, 'into_itself', 'A folder cannot be moved into itself or one of its subfolders');
    const leaf = from.split('/').at(-1) ?? from;
    const to = parentPath === null ? leaf : `${parentPath}/${leaf}`;
    if (to === from) return HttpResponse.json({ ok: true, newPath: from });
    if (list.some((f) => f.path === to) || to.toUpperCase() === 'INBOX')
      return refuse(409, 'exists', 'A folder with this name already exists there');
    for (const f of list) if (under(f.path, from)) f.path = to + f.path.slice(from.length);
    mail.repathFolderMail(accountId, from, to);
    return HttpResponse.json({ ok: true, newPath: to });
  }),
  http.post(path('mail.markAllRead'), async ({ request }) => {
    const { accountId, folder } = await json<{ accountId: string; folder: string }>(request);
    const changed = mail.markFolderRead(accountId, folder);
    const row = foldersOf(accountId).find((f) => f.path === folder);
    if (row) {
      row.unread_count = 0;
      row.cached_unread_count = 0;
    }
    echoFlags(changed, { is_read: true }, false, () => accountId);
    return HttpResponse.json({ ok: true });
  }),
  http.post(path('mail.deleteFolder'), async ({ request }) => {
    const { accountId, path: p } = await json<{ accountId: string; path: string }>(request);
    const list = foldersOf(accountId);
    extras.folders.set(
      accountId,
      list.filter((f) => f.path !== p),
    );
    return HttpResponse.json({ ok: true });
  }),
  http.post(path('mail.emptyFolder'), () => HttpResponse.json({ ok: true, started: true }, { status: 202 })),
  http.get(path('mail.getHeaders'), ({ params }) => {
    const m = mail.findMail(String(params.id));
    return m ? HttpResponse.json({ headers: mail.headers(new Date(), m), subject: m.subject }) : notFound();
  }),
  http.get(path('mail.getRawMessage'), ({ params }) => {
    const m = mail.findMail(String(params.id));
    if (!m) return notFound();
    return new HttpResponse(`${mail.headers(new Date(), m)}\r\n\r\n${m.paragraphs.join('\r\n\r\n')}`, {
      headers: {
        'Content-Type': 'message/rfc822',
        'Content-Disposition': 'attachment; filename="message.eml"',
      },
    });
  }),
  http.post(path('mail.unsubscribe'), ({ params }) => {
    const id = String(params.id);
    const m = mail.findMail(id);
    if (!m) return notFound();
    if (!m.unsubscribe) return HttpResponse.json({ error: 'No unsubscribe header' }, { status: 400 });
    mail.unsubscribeMail(id);
    return HttpResponse.json({ ok: true, type: 'one-click' });
  }),
  http.post(path('mail.unsubscribeDone'), ({ params }) => {
    mail.unsubscribeMail(String(params.id));
    return HttpResponse.json({ ok: true });
  }),
  // A tiny PNG and PDF, so that the preview has something to show.
  http.get(path('mail.getAttachment'), ({ params, request }) => {
    const m = mail.findMail(String(params.id));
    const a = m?.attachments?.find((x) => x.part === String(params.part));
    if (!m || !a) return HttpResponse.json({ error: 'Attachment not found' }, { status: 404 });
    const inline = new URL(request.url).searchParams.get('inline') === '1';
    const file = previewFile(a.filename);
    const body = file
      ? file.bytes
      : a.type === 'image/png'
        ? PNG
        : a.type === 'application/pdf'
          ? PDF
          : 'log\n';
    return new HttpResponse(body as BodyInit, {
      headers: {
        'Content-Type': a.type,
        'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${a.filename}"`,
        'Content-Security-Policy': "sandbox; default-src 'none'; base-uri 'none'",
      },
    });
  }),
  // The tile of a picture asks for its thumbnail: the same tiny PNG, as the server answers with a small image.
  http.get(path('mail.getAttachmentThumbnail'), ({ params }) => {
    const m = mail.findMail(String(params.id));
    const a = m?.attachments?.find((x) => x.part === String(params.part));
    if (!m || !a || !a.type.startsWith('image/'))
      return HttpResponse.json({ error: 'Attachment not found' }, { status: 404 });
    return new HttpResponse(PNG as BodyInit, { headers: { 'Content-Type': 'image/png' } });
  }),
  http.get(path('mailSend.listScheduled'), () =>
    HttpResponse.json({ messages: scheduled(), moreSent: false }),
  ),
  http.post(path('mailSend.sendScheduledNow'), ({ params }) => {
    const m = scheduled().find((x) => x.id === params.id);
    if (!m) return HttpResponse.json({ error: 'Not found' }, { status: 404 });
    const undoUntil = new Date(Date.now() + 10_000).toISOString();
    const previous = { ...m };
    m.status = 'scheduled';
    m.sendingNow = true;
    m.sendAt = undoUntil;
    undoTokens.set(m.id, previous);
    return HttpResponse.json({
      status: 'scheduled',
      sendAt: undoUntil,
      undoToken: `undo-${m.id}`,
      undoUntil,
    });
  }),
  http.post(path('mailSend.undoScheduledSendNow'), ({ params }) => {
    const i = scheduled().findIndex((x) => x.id === params.id);
    const previous = undoTokens.get(String(params.id));
    if (i < 0 || !previous) return HttpResponse.json({ error: 'Not found' }, { status: 404 });
    extras.scheduled[i] = previous;
    return HttpResponse.json({ status: previous.status, sendAt: previous.sendAt });
  }),
  http.post(path('mailSend.cancelScheduled'), ({ params }) => {
    const m = scheduled().find((x) => x.id === params.id);
    if (!m) return HttpResponse.json({ error: 'Not found' }, { status: 404 });
    const undoUntil = new Date(Date.now() + 600_000).toISOString();
    undoTokens.set(m.id, { ...m });
    m.status = 'cancelled';
    m.restoreUntil = undoUntil;
    return HttpResponse.json({ status: 'cancelled', undoUntil });
  }),
  http.post(path('mailSend.restoreScheduled'), ({ params }) => {
    const i = scheduled().findIndex((x) => x.id === params.id);
    const previous = undoTokens.get(String(params.id));
    if (i < 0 || !previous) return HttpResponse.json({ error: 'Not found' }, { status: 404 });
    extras.scheduled[i] = previous;
    return HttpResponse.json({ status: previous.status, sendAt: previous.sendAt });
  }),
];

// 1×1 transparent PNG, and a one-page PDF that says "Aperçu".
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='),
  (c) => c.charCodeAt(0),
);
const PDF = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 144]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 24 Tf 72 72 Td (Rapport) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF
`;
