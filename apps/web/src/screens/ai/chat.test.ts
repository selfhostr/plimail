import { describe, expect, it } from 'vitest';
import { streamChat } from './chat.ts';

function sse(body: string): typeof fetch {
  return async () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const ask = {
  messages: [{ role: 'user' as const, content: 'Quand part mon vol ?' }],
  context: { draft: null, replyTo: null },
};

describe('streamChat', () => {
  // The Assistant of Courrier with its mail tools: the server plays the rounds, then sends the whole answer as
  // one delta, with a `search` event per search and no `found`.
  it('takes an answer of the mail tools: searches, then the whole text in one delta, no found list', async () => {
    const searches: string[] = [];
    const texts: string[] = [];
    const answer = await streamChat(ask, {
      fetch: sse(
        'event: search\ndata: {"query":"vol after:2026-12-01"}\n\n' +
          'event: search\ndata: {"query":"billet Genève"}\n\n' +
          'event: delta\ndata: {"text":"Votre vol part le 20 décembre à 7 h 05 (mail de Swiss du 2 décembre)."}\n\n' +
          'event: done\ndata: {}\n\n',
      ),
      onSearch: (q) => searches.push(q),
      onText: (t) => texts.push(t),
    });
    expect(searches).toEqual(['vol after:2026-12-01', 'billet Genève']);
    expect(texts).toEqual(['Votre vol part le 20 décembre à 7 h 05 (mail de Swiss du 2 décembre).']);
    expect(answer).toEqual({ text: 'Votre vol part le 20 décembre à 7 h 05 (mail de Swiss du 2 décembre).' });
  });

  it('takes the found event of the Assistant: the messages its text cites, with their ref', async () => {
    const m = {
      ref: 'm1',
      id: 'x',
      accountId: 'a',
      folder: 'INBOX',
      subject: 'Vol',
      fromName: 'Swiss',
      fromEmail: null,
      date: null,
      snippet: null,
      isRead: true,
      hasAttachments: false,
    };
    const answer = await streamChat(ask, {
      fetch: sse(
        `event: delta\ndata: {"text":"Part le 20 [m1]."}\n\nevent: found\ndata: ${JSON.stringify({ messages: [m] })}\n\nevent: done\ndata: {}\n\n`,
      ),
    });
    expect(answer).toEqual({ text: 'Part le 20 [m1].', found: [m] });
  });
});
