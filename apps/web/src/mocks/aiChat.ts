// `POST /api/ai/chat` (contract in screens/ai/chat.ts), mocked: the answer streams word by word and quotes what
// the request carried, so that a test can see the draft and the message being answered reached the server.
// Without a draft (the Assistant of Courrier) it says whether it reads an open message; "résume" gets a summary
// and "réponse" a whole reply.
// A request to agree for Thursday, or to be more polite, gets a whole body, as the server's prompt asks for one.
// Messages stand in for failures: "panne" answers 502 `ai_unreachable`, "quota" 429 `ai_quota` (retryAfter 90),
// "sans clé" 409 `ai_not_configured`.
// About an event (`context.event`) it says so; "semaine" or "libre" looks into the calendar fixtures (`context.calendar`):
// a `read` event, then an answer citing the events of the week as `[e1]`.
// Files (`context.files`) are named in a whole mail; one the mock does not have is a 404, as on the server.
// "Compare" with a mail open wants the other mails: an `ask` event, then, once allowed, a search, a mail read and a reply.
// Search mode (`context.search`) searches the mail fixtures with each word of 4 letters or more of the request in
// turn, as the model would, until one finds something: a `search` event for each, then `found` and a sentence.

import type { AiEventItem, AiFoundMessage, AiRead, SseProposal } from '@plimail/contract';
import { HttpResponse, http } from 'msw';
import { uuid } from '../app/uuid.ts';
import { CHAT_PATH, type ChatRequest } from '../screens/ai/chat.ts';
import { mockupDecemberEvents, mockupWeekEvents } from './fixtures.ts';
import { searchResults } from './mailFixtures.ts';

/** The requests the mock received, for the tests. */
export const chatRequests: ChatRequest[] = [];

/** The browser mock reads `plimail.mock.chatPaceMs` once, so that an end-to-end test can watch an answer grow. */
let paceMs = (() => {
  try {
    const v = Number(globalThis.localStorage?.getItem('plimail.mock.chatPaceMs'));
    return Number.isFinite(v) && v > 0 ? v : 10;
  } catch {
    return 10;
  }
})();
export function setChatPace(ms: number) {
  paceMs = ms;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What search mode does with the request: the searches run, what they found, the sentence. */
function searchFor(req: ChatRequest): { queries: string[]; found: AiFoundMessage[]; text: string } {
  const asked = req.messages.at(-1)?.content.toLowerCase() ?? '';
  const words = asked.match(/[\p{L}\d]{4,}/gu) ?? [];
  const queries: string[] = [];
  let found: AiFoundMessage[] = [];
  for (const word of words.slice(0, 4)) {
    queries.push(word);
    found = searchResults(new Date(), word, { limit: 5 }).messages.map((m) => ({
      id: m.id,
      accountId: m.account_id,
      folder: m.folder,
      subject: m.subject,
      fromName: m.from_name,
      fromEmail: m.from_email,
      date: m.date,
      snippet: m.snippet,
      isRead: m.is_read,
      hasAttachments: m.has_attachments,
    }));
    if (found.length) break;
  }
  const text = found.length
    ? `J’ai trouvé ${found.length === 1 ? 'un mail' : `${found.length} mails`} qui correspond${found.length === 1 ? '' : 'ent'}.`
    : 'Je n’ai trouvé aucun mail qui corresponde.';
  return { queries, found, text };
}

type Looked = {
  found: AiFoundMessage[];
  events?: AiEventItem[];
  read?: AiRead;
  proposal?: SseProposal;
  text: string;
};

/** The model the mock says it answered with, as OpenRouter names it. */
export const MOCK_MODEL = 'mistralai/mistral-5-flash';

/** "Mets ... dans mon agenda": an event at the time of one the fixtures have. */
function proposalFor(): Looked {
  const there = [...mockupWeekEvents(), ...mockupDecemberEvents()].find((o) => o.summary === 'Dentiste');
  if (!there) return { found: [], text: 'Quel jour et à quelle heure ?' };
  const { eventId, recurrenceId, summary, start, end, allDay } = there;
  return {
    found: [],
    text: 'Vérifiez l’événement, puis ajoutez-le. Il tombe en même temps que « Dentiste ».',
    proposal: {
      event: { summary: 'Visite du bureau', start, end, allDay: false, location: null, description: null },
      overlaps: [{ eventId, recurrenceId, summary, start, end, allDay }],
    },
  };
}

const DAY = 86_400_000;

/** The week of the calendar fixtures, Monday to Sunday. */
function weekFor(): Looked {
  const now = new Date();
  const monday = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const [from, to] = [iso(monday), iso(monday + 6 * DAY)];
  const events = [...mockupWeekEvents(), ...mockupDecemberEvents()]
    .filter((o) => o.start.slice(0, 10) >= from && o.start.slice(0, 10) <= to)
    .slice(0, 8)
    .map((o, i) => ({
      ref: `e${i + 1}`,
      eventId: o.eventId,
      recurrenceId: o.recurrenceId,
      summary: o.summary,
      start: o.start,
      end: o.end,
      allDay: o.allDay,
    }));
  const lines = events.map((e) => `- [${e.ref}]`);
  const text = events.length ? `Voici votre semaine :\n${lines.join('\n')}` : 'Rien de prévu cette semaine.';
  return { found: [], events, read: { calendar: { from, to } }, text };
}

/** The Assistant citing mail it found: `[m1]` for a message of the fixtures, and a mark the server never gave. */
function citedFor(withFile = false): Looked {
  const [m] = searchResults(new Date(), 'shadow', { limit: 1 }).messages;
  const found: AiFoundMessage[] = m
    ? [
        {
          ref: 'm1',
          id: m.id,
          accountId: m.account_id,
          folder: m.folder,
          subject: m.subject,
          fromName: m.from_name,
          fromEmail: m.from_email,
          date: m.date,
          snippet: m.snippet,
          isRead: m.is_read,
          hasAttachments: m.has_attachments,
          ...(withFile ? { files: [{ part: '2', name: 'rapport-shadow-run.pdf' }] } : {}),
        },
      ]
    : [];
  return {
    found,
    ...(withFile ? { read: { inbox: 'unread' as const } } : {}),
    text: withFile ? 'Le rapport est ici : [m1]' : 'Le lancement est validé [m1], voir aussi [m7].',
  };
}

function answerTo(req: ChatRequest): string {
  const asked = req.messages.at(-1)?.content.toLowerCase() ?? '';
  if (asked.includes('jeudi')) return 'Bonjour,\n\nC’est d’accord pour jeudi, je serai là.\n\nBelle journée,';
  if (asked.includes('poli')) {
    return 'Bonjour,\n\nMerci beaucoup pour votre message. Je reviens vers vous dès que possible.\n\nBien cordialement,';
  }
  const names = (req.context.files ?? []).map((id) => givenFiles.get(id));
  if (names.length) return `Bonjour,\n\nVoici ce que dit ${names.join(' et ')}.\n\nBelle journée,`;
  if (!req.context.draft) {
    if (req.context.event) {
      return asked.includes('invités')
        ? 'Bonjour,\n\nJe vous confirme notre rendez-vous.\n\nÀ bientôt,'
        : 'Je lis l’événement ouvert : prévoyez dix minutes de trajet et confirmez la réservation.';
    }
    // The Assistant without a draft: the open message, or nothing.
    if (!req.context.message) return 'Aucun mail n’est ouvert : je réponds à votre question seule.';
    if (asked.includes('résume')) {
      return 'Résumé du fil :\n- Le lancement peut se faire ce soir.\n- Il attend votre validation. (Je lis le message ouvert et son fil.)';
    }
    if (asked.includes('réponse')) return 'Bonjour,\n\nJe valide, vous pouvez lancer ce soir.\n\nMerci,';
    return 'Je lis le message ouvert et son fil.';
  }
  const draft = req.context.draft.text.trim();
  const quoted = draft
    ? `votre brouillon commence par « ${draft.slice(0, 40)} »`
    : 'votre brouillon est vide';
  const re = req.context.replyTo ? ' Je lis aussi le message auquel vous répondez.' : '';
  return `Voici une proposition : Bonjour, merci pour votre message, je reviens vers vous très vite. (${quoted}.)${re}`;
}

/** The files the mock received, by id: their name, for its answers. */
export const givenFiles = new Map<string, string>();

export const aiChatHandlers = [
  // A file is read by its name here: "scan" has no text, "long" is cut, an image is not read by the model.
  http.post('*/api/ai/files', async ({ request }) => {
    const name = decodeURIComponent(request.headers.get('X-Filename') ?? '');
    const size = (await request.arrayBuffer()).byteLength;
    if (paceMs) await wait(paceMs * 10);
    const id = uuid();
    givenFiles.set(id, name);
    const image = /\.(png|jpe?g|webp)$/i.test(name);
    const scan = name.toLowerCase().includes('scan');
    const pdf = name.toLowerCase().endsWith('.pdf');
    return HttpResponse.json(
      {
        id,
        name,
        size,
        kind: scan ? null : image ? 'image' : pdf ? 'pdf' : 'text',
        problem: scan ? 'no_text' : image ? 'no_images' : null,
        truncated: name.toLowerCase().includes('long'),
        pages: pdf && !scan ? 2 : null,
      },
      { status: 201 },
    );
  }),
  http.delete('*/api/ai/files/:id', ({ params }) =>
    givenFiles.delete(String(params.id))
      ? HttpResponse.json({ ok: true })
      : HttpResponse.json({ error: 'File not found' }, { status: 404 }),
  ),
  http.post(`*${CHAT_PATH}`, async ({ request }) => {
    const body = (await request.json()) as ChatRequest;
    chatRequests.push(body);
    const asked = body.messages.at(-1)?.content.trim().toLowerCase();
    if (body.context.files?.some((id) => !givenFiles.has(id))) {
      return HttpResponse.json({ error: 'File not found' }, { status: 404 });
    }
    if (asked === 'panne') {
      return HttpResponse.json({ error: 'Provider unreachable', code: 'ai_unreachable' }, { status: 502 });
    }
    if (asked === 'quota') {
      return HttpResponse.json(
        { error: 'Too many assistant requests', code: 'ai_quota', retryAfter: 90 },
        { status: 429 },
      );
    }
    if (asked === 'sans clé') {
      return HttpResponse.json(
        { error: 'The assistant needs a key first', code: 'ai_not_configured' },
        { status: 409 },
      );
    }
    const enc = new TextEncoder();
    const send = (event: string, data: unknown) =>
      enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const free = !body.context.search && !body.context.draft;
    const cites =
      free && asked?.includes('cite')
        ? citedFor()
        : free && asked?.includes('retrouve')
          ? citedFor(true)
          : free && body.context.calendar && /^mets.*agenda/.test(asked ?? '')
            ? proposalFor()
            : free && body.context.calendar && /semaine|libre/.test(asked ?? '')
              ? weekFor()
              : null;
    const search = body.context.search ? searchFor(body) : null;
    const wants = free && !!body.context.message && !!asked?.includes('compare');
    const others = wants && body.context.otherMails ? citedFor().found : [];
    const pieces = (search?.text ?? cites?.text ?? answerTo(body)).match(/\S+\s*|\s+/g) ?? [];
    const stream = new ReadableStream<Uint8Array>({
      async start(ctrl) {
        for (const query of search?.queries ?? []) {
          if (paceMs) await wait(paceMs * 5);
          ctrl.enqueue(send('search', { query }));
        }
        if (others[0]) {
          ctrl.enqueue(send('search', { query: 'shadow' }));
          ctrl.enqueue(send('read', { message: others[0] }));
        }
        if (cites?.read) {
          ctrl.enqueue(send('read', cites.read));
          if (paceMs) await wait(paceMs * 20);
        }
        for (const p of pieces) {
          if (paceMs) await wait(paceMs);
          ctrl.enqueue(enc.encode(`event: delta\ndata: ${JSON.stringify({ text: p })}\n\n`));
        }
        if (search) ctrl.enqueue(send('found', { messages: search.found }));
        if (cites)
          ctrl.enqueue(
            send('found', { messages: cites.found, ...(cites.events ? { events: cites.events } : {}) }),
          );
        if (wants && !body.context.otherMails) ctrl.enqueue(send('ask', { searches: ['shadow'] }));
        if (cites?.proposal) ctrl.enqueue(send('proposal', cites.proposal));
        ctrl.enqueue(send('done', { model: MOCK_MODEL }));
        ctrl.close();
      },
    });
    return new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }),
];
