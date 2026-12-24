// The three wire protocols, spoken over raw HTTP so every byte goes through ai/http.ts (and so the outbound
// guard): no vendor SDK, which would open its own connections.
// - `ollama`: POST {base}/api/chat; a whole JSON answer, or NDJSON lines when streamed.
// - `openai`: POST {base}/chat/completions with a Bearer key (Mistral and any compatible server);
//   server-sent events `data: {...}` ending with `data: [DONE]` when streamed.
// - `anthropic`: POST {base}/v1/messages with `x-api-key`; server-sent events when streamed.
import type { AiProviderConfig } from './config.ts';
import { AiFailure, failureOfHttp, failureOfStatus, unusableAnswer } from './errors.ts';
import type { AiHttp, AiHttpResponse } from './http.ts';
import { VisibleText, withoutInvisible, withoutInvisibleIn } from './invisible.ts';
import { reasoningOf } from './modelTraits.ts';

export const ANTHROPIC_VERSION = '2023-06-01';
/** Room for the answer (and, on models that think, for the thinking before it). */
export const MAX_OUTPUT_TOKENS = 16_000;

export type Turn = { role: 'user' | 'assistant'; content: string };

/** An image that goes with the user turn, base64. Only for a model that takes images (ai/modelTraits.ts). */
export type ChatImage = { mime: 'image/jpeg' | 'image/webp'; data: string };

export type Chat = {
  system: string;
  /** Earlier turns of a conversation (`ai.chat`), oldest first, before `user`. Starts with a user turn. */
  history?: Turn[];
  user: string;
  images?: ChatImage[];
  /** Ask the provider for a JSON object where it supports it (the prompt asks anyway). */
  json: boolean;
};

/** A function the model may call (`ai.chat` in search mode): the parameters are a JSON Schema object. */
export type ToolDef = { name: string; description: string; parameters: Record<string, unknown> };

/** A call the model asked for; `id` is the provider's (made up for Ollama, which gives none). */
export type ToolCall = { id: string; name: string; args: Record<string, unknown> };

/**
 * The tools of a request, and the rounds already played after the user turn, in the provider's own shape
 * (an assistant message with its calls, then the results): opaque outside this file.
 */
export type ToolUse = {
  tools: ToolDef[];
  /** `none`: the model must answer in text now (the last round). */
  choice: 'auto' | 'none';
  exchange: unknown[];
};

/** One round of a conversation with tools: the text, the calls, and the assistant turn to send back. */
export type ToolRound = { text: string; calls: ToolCall[]; assistant: unknown; model: string | undefined };

/** Filled while an answer is read: the model the provider says it is from, which may not be the one asked for. */
export type Seen = { model?: string };

/** Told the characters a request sends to the provider, and those of its answer at their weight. */
export type Meter = { add(chars: number): void };

/** What a vendor asks for the text a model writes, next to the text it reads. */
const ANSWER_WEIGHT = 4;
/** An image costs about what a page of text does, whatever its bytes. */
const IMAGE_CHARS = 6_000;

export type Target = {
  provider: AiProviderConfig;
  baseUrl: string;
  apiKey: string | null;
  model: string;
  /** Counts what goes through this target, when somebody has to (ai/budget.ts). */
  meter?: Meter;
};

type Built = { url: string; headers: Record<string, string>; body: string };

/** The answer, counted: what came with it (the thinking of a model) is written by it too. */
function answered(t: Target, raw: string): string {
  t.meter?.add(Math.min(raw.length, MAX_OUTPUT_TOKENS * 4) * ANSWER_WEIGHT);
  return raw;
}

/** The user turn, with its images in the shape of the protocol. */
function userTurn(t: Target, chat: Chat): unknown {
  const images = chat.images ?? [];
  if (!images.length) return { role: 'user', content: chat.user };
  const text = { type: 'text', text: chat.user };
  switch (t.provider.protocol) {
    case 'ollama':
      return { role: 'user', content: chat.user, images: images.map((i) => i.data) };
    case 'openai':
      return {
        role: 'user',
        content: [
          text,
          ...images.map((i) => ({
            type: 'image_url',
            image_url: { url: `data:${i.mime};base64,${i.data}` },
          })),
        ],
      };
    case 'anthropic':
      return {
        role: 'user',
        content: [
          ...images.map((i) => ({
            type: 'image',
            source: { type: 'base64', media_type: i.mime, data: i.data },
          })),
          text,
        ],
      };
  }
}

/** What the model gets is what a person can see: see ai/invisible.ts. */
const visibleChat = (chat: Chat): Chat => ({
  ...chat,
  system: withoutInvisible(chat.system),
  user: withoutInvisible(chat.user),
  ...(chat.history ? { history: withoutInvisibleIn(chat.history) } : {}),
});

export function buildRequest(t: Target, asked: Chat, stream: boolean, use?: ToolUse): Built {
  const chat = visibleChat(asked);
  const turns: unknown[] = [...(chat.history ?? []), userTurn(t, chat)];
  if (use) turns.push(...use.exchange);
  const messages = [{ role: 'system', content: chat.system }, ...turns];
  const fns = use?.tools.map((x) => ({
    type: 'function',
    function: { name: x.name, description: x.description, parameters: x.parameters },
  }));
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
  if (stream)
    headers.accept = t.provider.protocol === 'ollama' ? 'application/x-ndjson' : 'text/event-stream';
  switch (t.provider.protocol) {
    case 'ollama': {
      if (t.apiKey) headers.authorization = `Bearer ${t.apiKey}`;
      return {
        url: `${t.baseUrl}/api/chat`,
        headers,
        // No `tool_choice` on Ollama: the last round goes without the tools instead.
        body: JSON.stringify({
          model: t.model,
          messages,
          stream,
          ...(chat.json ? { format: 'json' } : {}),
          ...(use && use.choice === 'auto' ? { tools: fns } : {}),
        }),
      };
    }
    case 'openai': {
      if (t.apiKey) headers.authorization = `Bearer ${t.apiKey}`;
      // `response_format` is not understood by every compatible server: only the vendor gets it.
      const format =
        chat.json && t.provider.id === 'mistral' ? { response_format: { type: 'json_object' } } : {};
      return {
        url: `${t.baseUrl}/chat/completions`,
        headers,
        body: JSON.stringify({
          model: t.model,
          messages,
          stream,
          max_tokens: MAX_OUTPUT_TOKENS,
          ...reasoningOf(t),
          ...format,
          ...(use ? { tools: fns, tool_choice: use.choice } : {}),
        }),
      };
    }
    case 'anthropic': {
      headers['x-api-key'] = t.apiKey ?? '';
      headers['anthropic-version'] = ANTHROPIC_VERSION;
      return {
        url: `${t.baseUrl}/v1/messages`,
        headers,
        body: JSON.stringify({
          model: t.model,
          max_tokens: MAX_OUTPUT_TOKENS,
          system: chat.system,
          messages: turns,
          stream,
          ...(use
            ? {
                tools: use.tools.map((x) => ({
                  name: x.name,
                  description: x.description,
                  input_schema: x.parameters,
                })),
                tool_choice: { type: use.choice },
              }
            : {}),
        }),
      };
    }
  }
}

/** Sends the request; a non-2xx answer becomes an AiFailure before any byte reaches our client. */
export async function open(
  http: AiHttp,
  t: Target,
  chat: Chat,
  stream: boolean,
  signal?: AbortSignal,
): Promise<AiHttpResponse> {
  return send(http, t, chat, buildRequest(t, chat, stream), signal);
}

async function send(
  http: AiHttp,
  t: Target,
  chat: Chat,
  built: Built,
  signal?: AbortSignal,
): Promise<AiHttpResponse> {
  let res: AiHttpResponse;
  try {
    res = await http({ ...built, trusted: t.provider.trusted, signal });
  } catch (err) {
    throw failureOfHttp(err);
  }
  if (res.status < 200 || res.status >= 300) {
    res.cancel();
    throw failureOfStatus(res.status, res.headers);
  }
  const images = chat.images ?? [];
  t.meter?.add(built.body.length + images.reduce((sum, i) => sum + IMAGE_CHARS - i.data.length, 0));
  return res;
}

export async function readAll(res: AiHttpResponse): Promise<string> {
  const decoder = new TextDecoder();
  let out = '';
  try {
    for await (const chunk of res.chunks()) out += decoder.decode(chunk, { stream: true });
  } catch (err) {
    throw failureOfHttp(err);
  }
  return out + decoder.decode();
}

const refused = () => new AiFailure(502, 'ai_provider_error', 'The AI provider declined to answer');

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});

function see(seen: Seen | undefined, model: unknown): void {
  if (seen && typeof model === 'string' && model.trim()) seen.model = model.trim().slice(0, 200);
}

/** Mistral's models that think answer with a list of chunks, the thinking and the text: only the text is shown. */
function contentText(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  return (content as unknown[])
    .map(obj)
    .filter((x) => x.type === 'text' && typeof x.text === 'string')
    .map((x) => x.text as string)
    .join('');
}

/** The model wrote nothing: its thinking used up the room it had (MAX_OUTPUT_TOKENS). */
const outOfRoom = () =>
  new AiFailure(502, 'ai_provider_error', 'The model reached its length limit before it answered');

/** The text of a whole (non-streamed) answer. */
export async function complete(
  http: AiHttp,
  t: Target,
  chat: Chat,
  signal?: AbortSignal,
  seen?: Seen,
): Promise<string> {
  const res = await open(http, t, chat, false, signal);
  return textOf(t, answered(t, await readAll(res)), seen);
}

function textOf(t: Target, raw: string, seen?: Seen): string {
  let data: Json;
  try {
    data = obj(JSON.parse(raw));
  } catch {
    throw unusableAnswer();
  }
  see(seen, data.model);
  let text: unknown;
  switch (t.provider.protocol) {
    case 'ollama':
      if (data.error) throw new AiFailure(502, 'ai_provider_error', 'The AI provider answered with an error');
      text = obj(data.message).content;
      break;
    case 'openai': {
      const choice = obj((data.choices as unknown[] | undefined)?.[0]);
      if (choice.finish_reason === 'content_filter') throw refused();
      text = contentText(obj(choice.message).content);
      if (!text && choice.finish_reason === 'length') throw outOfRoom();
      break;
    }
    case 'anthropic': {
      if (data.stop_reason === 'refusal') throw refused();
      const blocks = Array.isArray(data.content) ? (data.content as unknown[]) : [];
      text = blocks
        .map(obj)
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('');
      break;
    }
  }
  if (typeof text !== 'string') throw unusableAnswer();
  return withoutInvisible(text);
}

/** The arguments of a call, some of which are shown to the user (a search, a proposed event). */
const argsOf = (v: unknown): Record<string, unknown> => {
  if (typeof v !== 'string') return withoutInvisibleIn(obj(v));
  try {
    return withoutInvisibleIn(obj(JSON.parse(v)));
  } catch {
    return {};
  }
};

/** One non-streamed round with tools: the text (possibly empty) and the calls the model asks for. */
export async function completeRound(
  http: AiHttp,
  t: Target,
  chat: Chat,
  use: ToolUse,
  signal?: AbortSignal,
): Promise<ToolRound> {
  const raw = answered(
    t,
    await readAll(await send(http, t, chat, buildRequest(t, chat, false, use), signal)),
  );
  let data: Json;
  try {
    data = obj(JSON.parse(raw));
  } catch {
    throw unusableAnswer();
  }
  const calls: ToolCall[] = [];
  let assistant: unknown;
  switch (t.provider.protocol) {
    case 'ollama': {
      if (data.error) throw new AiFailure(502, 'ai_provider_error', 'The AI provider answered with an error');
      const message = obj(data.message);
      const list = Array.isArray(message.tool_calls) ? (message.tool_calls as unknown[]) : [];
      list.forEach((c, i) => {
        const fn = obj(obj(c).function);
        if (typeof fn.name === 'string')
          calls.push({ id: `call_${i}`, name: fn.name, args: argsOf(fn.arguments) });
      });
      assistant = { role: 'assistant', content: message.content ?? '', tool_calls: list };
      break;
    }
    case 'openai': {
      const choice = obj((data.choices as unknown[] | undefined)?.[0]);
      if (choice.finish_reason === 'content_filter') throw refused();
      const message = obj(choice.message);
      const list = Array.isArray(message.tool_calls) ? (message.tool_calls as unknown[]) : [];
      for (const c of list) {
        const call = obj(c);
        const fn = obj(call.function);
        if (typeof fn.name === 'string' && typeof call.id === 'string') {
          calls.push({ id: call.id, name: fn.name, args: argsOf(fn.arguments) });
        }
      }
      assistant = {
        role: 'assistant',
        // As it came when it holds the thinking: the models that think want it back with the results.
        content: typeof message.content === 'string' || Array.isArray(message.content) ? message.content : '',
        ...(list.length ? { tool_calls: list } : {}),
        ...(message.reasoning_details
          ? { reasoning_details: message.reasoning_details }
          : typeof message.reasoning === 'string'
            ? { reasoning: message.reasoning }
            : {}),
      };
      break;
    }
    case 'anthropic': {
      if (data.stop_reason === 'refusal') throw refused();
      const blocks = Array.isArray(data.content) ? (data.content as unknown[]).map(obj) : [];
      for (const b of blocks) {
        if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
          calls.push({ id: b.id, name: b.name, args: argsOf(b.input) });
        }
      }
      // Sent back as they came (thinking blocks included): the API checks them.
      assistant = { role: 'assistant', content: blocks };
      break;
    }
  }
  const seen: Seen = {};
  const text = calls.length ? textOrEmpty(t, raw, seen) : textOf(t, raw, seen);
  return { text, calls, assistant, model: seen.model };
}

function textOrEmpty(t: Target, raw: string, seen: Seen): string {
  try {
    return textOf(t, raw, seen);
  } catch {
    return '';
  }
}

/** The turns that give the results of `calls` back to the model, `results[i]` for `calls[i]`. */
export function toolResults(t: Target, calls: ToolCall[], given: string[]): unknown[] {
  const results = given.map(withoutInvisible);
  switch (t.provider.protocol) {
    case 'anthropic':
      return [
        {
          role: 'user',
          content: calls.map((c, i) => ({
            type: 'tool_result',
            tool_use_id: c.id,
            content: results[i] ?? '',
          })),
        },
      ];
    case 'ollama':
      return calls.map((c, i) => ({ role: 'tool', tool_name: c.name, content: results[i] ?? '' }));
    case 'openai':
      return calls.map((c, i) => ({
        role: 'tool',
        tool_call_id: c.id,
        // Mistral wants the name back; OpenAI's own API does not take it.
        ...(t.provider.id === 'mistral' ? { name: c.name } : {}),
        content: results[i] ?? '',
      }));
  }
}

/** Lines of a byte stream, `\n` or `\r\n` separated; the last unterminated line too. */
async function* linesOf(chunks: AsyncIterable<Uint8Array>): AsyncIterable<string> {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true });
    let at = buffer.indexOf('\n');
    while (at !== -1) {
      yield buffer.slice(0, at).replace(/\r$/, '');
      buffer = buffer.slice(at + 1);
      at = buffer.indexOf('\n');
    }
  }
  buffer += decoder.decode();
  if (buffer) yield buffer.replace(/\r$/, '');
}

/** The JSON payloads of a server-sent event stream (`data:` lines; other fields ignored). */
async function* sseData(chunks: AsyncIterable<Uint8Array>): AsyncIterable<string> {
  let data: string[] = [];
  for await (const line of linesOf(chunks)) {
    if (line === '') {
      if (data.length) yield data.join('\n');
      data = [];
    } else if (line.startsWith('data:')) {
      data.push(line.slice(5).replace(/^ /, ''));
    }
  }
  if (data.length) yield data.join('\n');
}

const parse = (s: string): Json => {
  try {
    return obj(JSON.parse(s));
  } catch {
    throw unusableAnswer();
  }
};

/**
 * Pieces of text of a streamed answer, as they come. Throws an AiFailure when the provider fails on the
 * way (an error event, a refusal, a cut connection, an unreadable event, no end marker).
 */
export async function* deltas(t: Target, res: AiHttpResponse, seen?: Seen): AsyncIterable<string> {
  const visible = new VisibleText();
  for await (const piece of pieces(t, res, seen)) {
    t.meter?.add(piece.length * ANSWER_WEIGHT);
    const text = visible.push(piece);
    if (text) yield text;
  }
  const rest = visible.end();
  if (rest) yield rest;
}

async function* pieces(t: Target, res: AiHttpResponse, seen?: Seen): AsyncIterable<string> {
  let finished = false;
  let written = false;
  let cut = false;
  try {
    switch (t.provider.protocol) {
      case 'ollama':
        for await (const line of linesOf(res.chunks())) {
          if (!line.trim()) continue;
          const ev = parse(line);
          if (ev.error)
            throw new AiFailure(502, 'ai_provider_error', 'The AI provider failed while answering');
          see(seen, ev.model);
          const piece = obj(ev.message).content;
          if (typeof piece === 'string' && piece) yield piece;
          if (ev.done === true) finished = true;
        }
        break;
      case 'openai':
        for await (const data of sseData(res.chunks())) {
          if (data.trim() === '[DONE]') {
            finished = true;
            break;
          }
          const ev = parse(data);
          if (ev.error)
            throw new AiFailure(502, 'ai_provider_error', 'The AI provider failed while answering');
          const choice = obj((ev.choices as unknown[] | undefined)?.[0]);
          if (choice.finish_reason === 'content_filter') throw refused();
          see(seen, ev.model);
          if (choice.finish_reason === 'length') cut = true;
          const piece = contentText(obj(choice.delta).content);
          if (typeof piece === 'string' && piece) {
            written = true;
            yield piece;
          }
        }
        break;
      case 'anthropic':
        for await (const data of sseData(res.chunks())) {
          const ev = parse(data);
          if (ev.type === 'error') {
            const kind = obj(ev.error).type;
            if (kind === 'rate_limit_error') {
              throw new AiFailure(429, 'ai_quota', 'The AI provider refused: quota or rate limit reached');
            }
            throw new AiFailure(502, 'ai_provider_error', 'The AI provider failed while answering');
          }
          if (ev.type === 'message_start') see(seen, obj(ev.message).model);
          if (ev.type === 'content_block_delta') {
            const d = obj(ev.delta);
            if (d.type === 'text_delta' && typeof d.text === 'string' && d.text) yield d.text;
          }
          if (ev.type === 'message_delta' && obj(ev.delta).stop_reason === 'refusal') throw refused();
          if (ev.type === 'message_stop') {
            finished = true;
            break;
          }
        }
        break;
    }
  } catch (err) {
    throw failureOfHttp(err);
  } finally {
    res.cancel();
  }
  if (!finished)
    throw new AiFailure(502, 'ai_unreachable', 'The AI provider stopped before the end of its answer');
  if (cut && !written) throw outOfRoom();
}
