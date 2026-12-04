// `POST /api/ai/chat` (contract in screens/ai/chat.ts), mocked: the answer streams word by word and quotes what
// the request carried, so that a test can see the draft and the message being answered reached the server.
// A message that says "panne" is answered with a 502 `ai_unreachable`.
import { HttpResponse, http } from 'msw';
import { CHAT_PATH, type ChatRequest } from '../screens/ai/chat.ts';

/** The requests the mock received, for the tests. */
export const chatRequests: ChatRequest[] = [];

let paceMs = 10;
export function setChatPace(ms: number) {
  paceMs = ms;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function answerTo(req: ChatRequest): string {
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
    if (body.messages.at(-1)?.content.trim().toLowerCase() === 'panne') {
      return HttpResponse.json({ error: 'Provider unreachable', code: 'ai_unreachable' }, { status: 502 });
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
