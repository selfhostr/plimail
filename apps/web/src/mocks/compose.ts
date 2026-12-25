// Compose routes for `vite --mode mock` and component tests, with the data of apps/web/e2e/mockups/Ecrire.dc.html.
// Sends, drafts and scheduled sends are kept in memory so the whole journey works: a held send stays
// `pending` for its undo window, can be cancelled in it, and is `sent` after it.

import { route as contractRoute, type RouteId } from '@plimail/client';
import type { ContactSuggestion, MessageBody, MessageDetail } from '@plimail/contract';
import { HttpResponse, http } from 'msw';
import type { z } from 'zod';
import { uuid } from '../app/uuid.ts';
import * as fx from './fixtures.ts';

type In<S extends z.ZodType> = z.input<S>;

const selfhostr = fx.accounts[1];
if (!selfhostr) throw new Error('no selfhostr account');

/** Suggestions of `search.contacts` for the mockup's recipients, ahead of the address book's (handlers.ts). */
export const contacts: In<typeof ContactSuggestion>[] = [
  { email: 'mathieu@selfhostr.test', name: 'Mathieu' },
  { email: 'factures@digitec.test', name: null },
];

/** The message the reply and forward tests start from. */
export const message: In<typeof MessageDetail> = {
  id: fx.id(7961),
  uid: '412',
  folder: 'INBOX',
  message_id: '<shadow-run-g3@selfhostr.test>',
  subject: 'shadow run G3',
  from_name: 'Mathieu',
  from_email: 'mathieu@selfhostr.test',
  to_addresses: [
    { name: 'Noé', email: 'noe@selfhostr.test' },
    { name: 'Sophie Martin', email: 'sophie.martin@perso.test' },
  ],
  cc_addresses: [{ name: 'Marc Dubois', email: 'marc@asso.test' }],
  reply_to: null,
  in_reply_to: null,
  thread_references: '<g3-plan@selfhostr.test>',
  date: '2026-11-30T08:52:00.000Z',
  snippet: "J'ai relu la PR du shadow run, deux remarques…",
  is_read: true,
  is_starred: false,
  has_attachments: true,
  account_id: selfhostr.id,
  account_name: selfhostr.name,
  account_email: selfhostr.email_address,
  account_color: '#4b6bff',
  delivery_addresses: null,
  category: null,
  list_unsubscribe: null,
  list_unsubscribe_post: null,
  unsubscribed_at: null,
};

export const messageBody: In<typeof MessageBody> = {
  html: null,
  darkCss: null,
  lightOnly: false,
  inlineImagesFitted: false,
  text: "J'ai relu la PR du shadow run, deux remarques.\nOn en parle demain ?",
  attachments: [{ part: '2', filename: 'mesures.csv', type: 'text/csv', size: 2048 }],
  pgp: null,
  hasBlockedRemoteImages: false,
  remoteImagesBlocked: false,
  remoteImagesProxied: false,
  trackersBlocked: 0,
  senderEmail: 'mathieu@selfhostr.test',
  senderName: 'Mathieu',
  forwardedFromEmail: null,
  forwardedFromName: null,
  forwardedVia: null,
  bccAddresses: [],
};

type Held = { status: 'pending' | 'sent' | 'cancelled'; sendAt: number };

/** In-memory state of the mocked server; `resetComposeMock()` clears it between tests. */
export const composeState = {
  nextUid: 900,
  held: new Map<string, Held>(),
  /** Ids of held sends released by « Envoyer » before their window ended. */
  sentNow: [] as string[],
  sends: [] as unknown[],
  drafts: [] as unknown[],
  deleted: [] as unknown[],
  scheduled: [] as unknown[],
  /** What `mailSend.uploadAttachment` keeps now. */
  uploads: [] as { id: string; filename: string; contentType: string; size: number }[],
};

export function resetComposeMock() {
  composeState.nextUid = 900;
  composeState.held.clear();
  composeState.sentNow.length = 0;
  composeState.sends.length = 0;
  composeState.drafts.length = 0;
  composeState.deleted.length = 0;
  composeState.scheduled.length = 0;
  composeState.uploads.length = 0;
}

function path(id: RouteId) {
  const r = contractRoute(id);
  return { method: r.method.toLowerCase() as 'get' | 'post' | 'delete', path: `*${r.path}` };
}

function on(id: RouteId, resolver: Parameters<typeof http.get>[1]) {
  const { method, path: p } = path(id);
  return http[method](p, resolver);
}

function heldStatus(id: string): Held['status'] | 'unknown' {
  const h = composeState.held.get(id);
  if (!h) return 'unknown';
  if (h.status === 'pending' && Date.now() >= h.sendAt) h.status = 'sent';
  return h.status;
}

export const composeHandlers = [
  // Mathieu of the mockup; any other search goes on to the address book's suggestions.
  on('search.contacts', ({ request }) => {
    const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase();
    const found = q
      ? contacts.filter(
          (c) => c.email.toLowerCase().startsWith(q) || (c.name ?? '').toLowerCase().startsWith(q),
        )
      : [];
    return found.length ? HttpResponse.json({ contacts: found.slice(0, 10) }) : undefined;
  }),
  // Only the compose tests' message: the mail screen's own handlers answer the others.
  on('mail.getMessage', ({ params }) => (params.id === message.id ? HttpResponse.json(message) : undefined)),
  on('mail.getBody', ({ params }) => (params.id === message.id ? HttpResponse.json(messageBody) : undefined)),
  // The fixtures have no source to read again: every original is quoted as text, as one without HTML.
  on('mailSend.getQuote', () => HttpResponse.json({ html: null, inline: [] })),
  // The reopened draft's file reads as its part name; every other attachment is the mail screen's.
  on('mail.getAttachment', ({ params }) =>
    params.id === fx.id(7801)
      ? HttpResponse.arrayBuffer(
          new TextEncoder().encode(`part ${String(params.part)}`).buffer as ArrayBuffer,
          {
            headers: { 'Content-Type': 'application/octet-stream' },
          },
        )
      : undefined,
  ),
  on('mailSend.saveDraft', async ({ request }) => {
    composeState.drafts.push(await request.json());
    return HttpResponse.json({ uid: composeState.nextUid++, folder: 'Drafts' });
  }),
  on('mailSend.uploadAttachment', async ({ request }) => {
    const contentType = request.headers.get('content-type') ?? '';
    const size = (await request.arrayBuffer()).byteLength;
    const up = {
      id: uuid(),
      filename: decodeURIComponent(request.headers.get('x-filename') ?? ''),
      contentType,
      size,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      ...(/^image\/(?:png|jpeg|gif|webp)$/.test(contentType) ? { inline: true } : {}),
    };
    composeState.uploads.push(up);
    return HttpResponse.json(up, { status: 201 });
  }),
  on('mailSend.deleteAttachment', ({ params }) => {
    const at = composeState.uploads.findIndex((u) => u.id === params.id);
    if (at < 0) return HttpResponse.json({ error: 'Attachment not found' }, { status: 404 });
    composeState.uploads.splice(at, 1);
    return HttpResponse.json({ ok: true });
  }),
  on('mailSend.deleteDraft', ({ params, request }) => {
    composeState.deleted.push({ uid: params.uid, query: new URL(request.url).search });
    return HttpResponse.json({ ok: true });
  }),
  on('mailSend.send', async ({ request }) => {
    const body = (await request.json()) as { undoSeconds?: number };
    composeState.sends.push(body);
    // A browser test sets `window.__mockSendOutcomes` before the page loads: one word for each request, in order.
    const word = (globalThis as { __mockSendOutcomes?: string[] }).__mockSendOutcomes?.shift();
    if (word === 'lost') return HttpResponse.error();
    if (word === 'cut') {
      const stream = new ReadableStream({
        start(c) {
          c.error(new TypeError('terminated'));
        },
      });
      return new HttpResponse(stream, { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (word === 'checksent')
      return HttpResponse.json({ error: 'May have been sent.', code: 'check_sent' }, { status: 409 });
    const undo = Math.min(body.undoSeconds ?? 0, 30);
    if (undo <= 0) return HttpResponse.json({ ok: true, sentFolder: 'Sent' });
    const pendingId = uuid();
    const sendAt = Date.now() + undo * 1000;
    composeState.held.set(pendingId, { status: 'pending', sendAt });
    return HttpResponse.json(
      {
        ok: true,
        pending: true,
        pendingId,
        sendAt: new Date(sendAt).toISOString(),
        remainingMs: undo * 1000,
      },
      { status: 202 },
    );
  }),
  on('mailSend.cancelSend', ({ params }) => {
    const id = String(params.id);
    const status = heldStatus(id);
    if (status === 'pending') {
      const h = composeState.held.get(id);
      if (h) h.status = 'cancelled';
      return HttpResponse.json({ cancelled: true });
    }
    return HttpResponse.json({ cancelled: false, status });
  }),
  on('mailSend.sendHeldNow', ({ params }) => {
    const id = String(params.id);
    const h = composeState.held.get(id);
    const started = h?.status === 'pending';
    // The window is cut short: the message goes out now.
    if (h && started) {
      h.sendAt = Date.now();
      composeState.sentNow.push(id);
    }
    return HttpResponse.json({ status: heldStatus(id) === 'unknown' ? 'unknown' : 'sent', started });
  }),
  on('mailSend.sendStatus', ({ params }) => {
    const status = heldStatus(String(params.id));
    return HttpResponse.json(status === 'sent' ? { status, result: { ok: true } } : { status });
  }),
  on('mailSend.createScheduled', async ({ request }) => {
    const body = (await request.json()) as { sendAt: string };
    // A browser test sets `window.__mockScheduledOutcomes` before the page loads: one word for each request.
    const word = (globalThis as { __mockScheduledOutcomes?: string[] }).__mockScheduledOutcomes?.shift();
    if (word === 'lost') return HttpResponse.error();
    // The row of the first try, deleted meanwhile: the server answers a key it knows with it, whatever became of it.
    if (word === 'cancelled')
      return HttpResponse.json({
        id: uuid(),
        sendAt: new Date(body.sendAt).toISOString(),
        status: 'cancelled',
      });
    composeState.scheduled.push(body);
    return HttpResponse.json(
      { id: uuid(), sendAt: new Date(body.sendAt).toISOString(), status: 'scheduled' },
      { status: 201 },
    );
  }),
];

/**
 * The accounts with signatures, as Réglages › Signatures assigns them: selfhostr has one, Perso has it off.
 * `window.__mockSignatures` may name selfhostr's signature HTML instead of `true`.
 */
const signedId = selfhostr.id;

export function signedAccounts(html = '<p>Noé Martin<br>selfhostr · infrastructure</p>') {
  return fx.accounts.map((a) =>
    a.id === signedId
      ? { ...a, signature: html, signature_enabled: true }
      : a.id === fx.accounts[0]?.id
        ? { ...a, signature: '<p>Noé</p>', signature_enabled: false }
        : a,
  );
}

/**
 * First of all handlers: with `window.__mockSignatures` set before the page loads (compose captures), the
 * accounts carry signatures; otherwise the other `accounts.list` handlers answer.
 */
export const signatureSwitch = on('accounts.list', () => {
  const signatures = (globalThis as { __mockSignatures?: boolean | string }).__mockSignatures;
  if (!signatures) return undefined;
  return HttpResponse.json(signedAccounts(typeof signatures === 'string' ? signatures : undefined));
});
