// What the providers answer beyond a plain text: the model that ran, the thinking of the models that think (sent back
// with the results of their tools, never shown), an answer cut before its first word.
import { describe, expect, it } from 'vitest';
import type { AiProviderConfig } from './config.ts';
import type { AiHttp } from './http.ts';
import { seesImages } from './modelTraits.ts';
import {
  buildRequest,
  type Chat,
  complete,
  completeRound,
  deltas,
  open,
  type Seen,
  type Target,
} from './providers.ts';

const target = (protocol: 'openai' | 'anthropic' | 'ollama', baseUrl = 'https://api.example/v1'): Target => ({
  provider: {
    id: protocol === 'openai' ? 'openai-compatible' : protocol,
    protocol,
    trusted: false,
  } as AiProviderConfig,
  baseUrl,
  apiKey: 'k',
  model: 'asked',
});
const CHAT: Chat = { system: 's', user: 'u', json: false };

const answering =
  (body: string): AiHttp =>
  async () =>
    ({
      status: 200,
      headers: new Headers(),
      chunks: async function* () {
        yield new TextEncoder().encode(body);
      },
      cancel: () => {},
    }) as never;
const whole = (o: unknown) => answering(JSON.stringify(o));
const sse = (...events: unknown[]) =>
  answering([...events.map((e) => `data: ${JSON.stringify(e)}\n\n`), 'data: [DONE]\n\n'].join(''));

async function streamed(http: AiHttp, t = target('openai')) {
  const seen: Seen = {};
  let text = '';
  for await (const piece of deltas(t, await open(http, t, CHAT, true), seen)) text += piece;
  return { text, ...seen };
}

const THOUGHT = [
  { type: 'thinking', thinking: [{ type: 'text', text: 'hmm, secret' }] },
  { type: 'text', text: 'Bonjour' },
];

describe('the answers of the providers', () => {
  it('names the model that ran, not the one asked for', async () => {
    const seen: Seen = {};
    const http = whole({ model: 'real', choices: [{ message: { content: 'Bonjour' } }] });
    expect(await complete(http, target('openai'), CHAT, undefined, seen)).toBe('Bonjour');
    expect(seen.model).toBe('real');
    expect(
      await streamed(
        sse(
          { model: 'real', choices: [{ delta: { content: 'Bon' } }] },
          { choices: [{ delta: { content: 'jour' } }] },
        ),
      ),
    ).toEqual({ text: 'Bonjour', model: 'real' });
    // Not said: nothing is made up.
    expect(await streamed(sse({ choices: [{ delta: { content: 'Oui' } }] }))).toEqual({ text: 'Oui' });
  });

  it('shows the text of an answer that comes with its thinking, whole or streamed', async () => {
    const http = whole({ choices: [{ message: { content: THOUGHT } }] });
    expect(await complete(http, target('openai'), CHAT)).toBe('Bonjour');
    expect((await streamed(sse({ choices: [{ delta: { content: THOUGHT } }] }))).text).toBe('Bonjour');
  });

  it('sends the thinking back unchanged with the results of the tools', async () => {
    const calls = [{ id: 'c1', type: 'function', function: { name: 'x', arguments: '{}' } }];
    const details = [{ type: 'reasoning.text', text: 'hmm', signature: 'sig' }];
    const use = { tools: [], choice: 'auto' as const, exchange: [] };
    const round = (message: unknown) =>
      completeRound(whole({ choices: [{ message }] }), target('openai'), CHAT, use);
    expect(
      (await round({ content: null, tool_calls: calls, reasoning: 'hmm', reasoning_details: details }))
        .assistant,
    ).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: calls,
      reasoning_details: details,
    });
    const chunks = await round({ content: THOUGHT, tool_calls: calls });
    expect(chunks.assistant).toMatchObject({ content: THOUGHT });
    expect(chunks.text).toBe('Bonjour');
  });

  it('says that the model ran out of room rather than give an empty answer', async () => {
    const cut = { choices: [{ finish_reason: 'length', message: { content: '' }, delta: {} }] };
    await expect(complete(whole(cut), target('openai'), CHAT)).rejects.toThrow(/length limit/);
    await expect(streamed(sse(cut))).rejects.toThrow(/length limit/);
    // Cut after some words: they stay.
    const some = { choices: [{ finish_reason: 'length', delta: { content: 'Bonj' } }] };
    expect((await streamed(sse(some))).text).toBe('Bonj');
  });

  it('asks OpenRouter alone for a short thinking', () => {
    const body = (baseUrl: string) =>
      JSON.parse(buildRequest(target('openai', baseUrl), CHAT, false).body) as Record<string, unknown>;
    expect(body('https://openrouter.ai/api/v1').reasoning).toEqual({ effort: 'low' });
    expect(body('https://openrouter.ai.evil.example/v1')).not.toHaveProperty('reasoning');
  });

  it('knows the models that see images by their name, wherever they come from', () => {
    for (const m of [
      'mistralai/mistral-5-flash',
      'mistral-5-flash',
      'openai/gpt-5-mini',
      'llama3.2-vision:11b',
    ]) {
      expect(seesImages(m), m).toBe(true);
    }
    for (const m of ['mistral-tiny', 'llama3.2', 'someone/unknown', '']) expect(seesImages(m), m).toBe(false);
  });
});
