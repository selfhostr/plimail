// `POST /api/ai/chat` (contract in screens/ai/chat.ts), mocked: the answer streams word by word and quotes what
// the request carried, so that a test can see the draft and the message being answered reached the server.
// Without a draft (the Assistant of Courrier) it says whether it reads an open message; "résume" gets a summary
// and "réponse" a whole reply.
// A request to agree for Thursday, or to be more polite, gets a whole body, as the server's prompt asks for one.
// Messages stand in for failures: "panne" answers 502 `ai_unreachable`, "quota" 429 `ai_quota` (retryAfter 90),
// "sans clé" 409 `ai_not_configured`.
import { HttpResponse, http } from 'msw';
import { CHAT_PATH, type ChatRequest } from '../screens/ai/chat.ts';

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

function answerTo(req: ChatRequest): string {
  const asked = req.messages.at(-1)?.content.toLowerCase() ?? '';
  if (asked.includes('jeudi')) return 'Bonjour,\n\nC’est d’accord pour jeudi, je serai là.\n\nBelle journée,';
  if (asked.includes('poli')) {
    return 'Bonjour,\n\nMerci beaucoup pour votre message. Je reviens vers vous dès que possible.\n\nBien cordialement,';
  }
  if (!req.context.draft) {
    // The Assistant of Courrier: the open message, or nothing.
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

export const aiChatHandlers = [
  http.post(`*${CHAT_PATH}`, async ({ request }) => {
    const body = (await request.json()) as ChatRequest;
    chatRequests.push(body);
    const asked = body.messages.at(-1)?.content.trim().toLowerCase();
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
    const pieces = answerTo(body).match(/\S+\s*|\s+/g) ?? [];
    const stream = new ReadableStream<Uint8Array>({
      async start(ctrl) {
        for (const p of pieces) {
          if (paceMs) await wait(paceMs);
          ctrl.enqueue(enc.encode(`event: delta\ndata: ${JSON.stringify({ text: p })}\n\n`));
        }
        ctrl.enqueue(enc.encode('event: done\ndata: {}\n\n'));
        ctrl.close();
      },
    });
    return new HttpResponse(stream, { headers: { 'Content-Type': 'text/event-stream' } });
  }),
];
