import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AI_CHAT_MAX_MESSAGES,
  AI_SEARCH_MAX_SHOWN,
  AiChatBody,
  AiDisabledError,
  AiInstancePatch,
  AiInstanceSettings,
  AiQuotaError,
  AiResult,
  AiRunBody,
  AiSettings,
  AiSettingsPatch,
  AiUpstreamError,
  ai,
  aiRoutes,
  SseChatError,
  SseDelta,
  SseDone,
  SseError,
  SseFound,
  SseSearch,
} from './ai.ts';

const specFile = readFileSync(new URL('../../../../specs/api/ai.md', import.meta.url), 'utf8');
const anchors = new Set(
  specFile
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) =>
      l
        .slice(3)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replace(/ /g, '-'),
    ),
);

describe('ai contract', () => {
  it('has unique route ids, each pointing at a spec anchor', () => {
    const ids = aiRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const route of aiRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/ai.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
    expect(ai.run.path).toBe('/api/ai/run');
  });

  it('accepts the settings, off and on; never a key', () => {
    const off = {
      enabled: false,
      source: 'instance',
      instance: null,
      provider: null,
      model: null,
      baseUrl: null,
      hasKey: false,
      translateTo: 'fr',
      providers: [],
    };
    expect(AiSettings.parse(off)).toEqual(off);
    const on = {
      ...off,
      enabled: true,
      provider: 'ollama',
      hasKey: false,
      providers: [
        {
          id: 'ollama',
          label: 'Ollama',
          local: true,
          needsKey: false,
          needsBaseUrl: false,
          defaultModel: 'llama3.2',
        },
      ],
    };
    expect(AiSettings.parse(on)).toBeTruthy();
    expect(AiSettingsPatch.safeParse({ apiKey: 'k'.repeat(4001) }).success).toBe(false);
    expect(AiSettingsPatch.parse({ apiKey: null, provider: null })).toEqual({ apiKey: null, provider: null });
    const onInstance = {
      ...off,
      enabled: true,
      instance: { provider: 'mistral', label: 'Mistral AI', model: 'mistral-small-latest', local: false },
    };
    expect(AiSettings.parse(onInstance)).toEqual(onInstance);
    expect(AiSettings.safeParse({ ...onInstance, source: 'admin' }).success).toBe(false);
  });

  it("describes the instance's account to an admin, never with its key", () => {
    const settings = {
      provider: 'openai-compatible',
      baseUrl: null,
      model: 'mistralai/mistral-small-3.2-24b-instruct',
      hasKey: true,
      allowPersonal: true,
      fromEnvironment: false,
      ready: true,
      providers: [],
      personalProviders: ['openai-compatible'],
    };
    expect(AiInstanceSettings.parse(settings)).toEqual(settings);
    expect(Object.keys(AiInstanceSettings.parse({ ...settings, apiKey: 'sk-x' }))).not.toContain('apiKey');
    expect(AiInstancePatch.parse({ apiKey: 'sk-x', allowPersonal: false })).toEqual({
      apiKey: 'sk-x',
      allowPersonal: false,
    });
    expect(AiInstancePatch.safeParse({ model: 'm'.repeat(201) }).success).toBe(false);
    expect(ai.updateInstance).toMatchObject({ method: 'PUT', path: '/api/ai/instance' });
  });

  it('validates a run request', () => {
    expect(
      AiRunBody.parse({ action: 'summarize', messageId: '3f2b8c1e-5a47-4d3e-9b6a-1c2d3e4f5a6b' }),
    ).toBeTruthy();
    expect(
      AiRunBody.parse({
        action: 'improve',
        text: 'hey',
        options: { timeZone: 'Europe/Zurich' },
      }),
    ).toBeTruthy();
    expect(AiRunBody.safeParse({ action: 'poem', text: 'x' }).success).toBe(false);
    expect(AiRunBody.safeParse({ action: 'tone', text: 'x' }).success).toBe(false);
    expect(AiRunBody.safeParse({ action: 'improve', text: 'x'.repeat(50_001) }).success).toBe(false);
  });

  it('accepts each result shape', () => {
    expect(AiResult.parse({ action: 'summarize', text: 'Zoe asks for the report by Friday.' })).toBeTruthy();
    expect(
      AiResult.parse({
        action: 'tasks',
        text: '',
        tasks: [
          { summary: 'Send the report', description: null, due: { value: '2026-12-04', dateOnly: true } },
        ],
      }),
    ).toBeTruthy();
    expect(
      AiResult.parse({
        action: 'event',
        text: '',
        event: {
          summary: 'Meeting',
          start: '2026-12-03T10:00:00+01:00',
          end: '2026-12-03T11:00:00+01:00',
          allDay: false,
          location: null,
          description: null,
        },
      }),
    ).toBeTruthy();
    expect(AiResult.parse({ action: 'event', text: '', event: null })).toBeTruthy();
  });

  it('accepts the stream events and the coded errors', () => {
    expect(SseDelta.parse({ text: 'Bon' })).toEqual({ text: 'Bon' });
    expect(SseError.parse({ error: 'cut', code: 'ai_unreachable' })).toBeTruthy();
    expect(AiDisabledError.parse({ error: 'off', code: 'ai_disabled' })).toBeTruthy();
    expect(AiQuotaError.parse({ error: 'later', code: 'ai_quota', retryAfter: 12 })).toBeTruthy();
    expect(AiQuotaError.parse({ error: 'later', code: 'ai_quota', retryAfter: null })).toBeTruthy();
    expect(AiUpstreamError.safeParse({ error: 'x', code: 'ai_quota' }).success).toBe(false);
  });

  it('validates a chat request as the frontend sends it', () => {
    const context = {
      draft: { subject: 'Re: Plan', text: 'Bonjour Zoe,', to: ['zoe@example.org'] },
      replyTo: { messageId: '3f2b8c1e-5a47-4d3e-9b6a-1c2d3e4f5a6b' },
    };
    const messages = [
      { role: 'user', content: 'Propose une réponse polie' },
      { role: 'assistant', content: 'Bonjour Zoe, merci pour votre message.' },
      { role: 'user', content: 'Plus court' },
    ];
    expect(AiChatBody.parse({ messages, context })).toBeTruthy();
    expect(AiChatBody.parse({ messages, context: { ...context, replyTo: null } })).toBeTruthy();
    expect(AiChatBody.safeParse({ messages: [], context }).success).toBe(false);
    expect(
      AiChatBody.parse({
        messages,
        context: { draft: null, replyTo: null, message: { messageId: context.replyTo.messageId } },
      }).context.message,
    ).toEqual({ messageId: context.replyTo.messageId });
    expect(AiChatBody.parse({ messages, context: { draft: null, replyTo: null } }).context.draft).toBeNull();
    expect(
      AiChatBody.safeParse({ messages, context: { ...context, message: { messageId: 'x'.repeat(101) } } })
        .success,
    ).toBe(false);
    const many = Array.from({ length: AI_CHAT_MAX_MESSAGES + 1 }, () => messages[0]);
    expect(AiChatBody.safeParse({ messages: many, context }).success).toBe(false);
    expect(AiChatBody.safeParse({ messages: [{ role: 'system', content: 'x' }], context }).success).toBe(
      false,
    );
    expect(
      AiChatBody.safeParse({ messages: [{ role: 'user', content: 'x'.repeat(20_001) }], context }).success,
    ).toBe(false);
    expect(SseDone.parse({})).toEqual({});
    expect(SseChatError.parse({ error: 'later', code: 'ai_quota', retryAfter: 30 })).toBeTruthy();
    expect(SseChatError.parse({ error: 'cut', code: 'ai_unreachable' })).toBeTruthy();
  });
});

describe('ai.chat search mode', () => {
  const found = {
    id: '00000000-0000-4000-8000-000000000001',
    accountId: '00000000-0000-4000-8000-000000000002',
    folder: 'INBOX',
    subject: 'Facture novembre',
    fromName: 'Swisscom',
    fromEmail: 'billing@swisscom.example',
    date: '2026-11-03T08:00:00.000Z',
    snippet: 'Votre facture',
    isRead: true,
    hasAttachments: true,
  };

  it('takes `search` in the context and types the search and found events', () => {
    const body = AiChatBody.parse({
      messages: [{ role: 'user', content: 'la facture Swisscom de novembre' }],
      context: { draft: null, replyTo: null, search: true },
    });
    expect(body.context.search).toBe(true);
    expect(AiChatBody.safeParse({ ...body, context: { ...body.context, search: 'yes' } }).success).toBe(
      false,
    );
    expect(SseSearch.parse({ query: 'from:swisscom after:2026-11-01' })).toBeTruthy();
    expect(SseFound.parse({ messages: [found] }).messages).toHaveLength(1);
    expect(SseFound.parse({ messages: [] }).messages).toEqual([]);
    const tooMany = Array.from({ length: AI_SEARCH_MAX_SHOWN + 1 }, () => found);
    expect(SseFound.safeParse({ messages: tooMany }).success).toBe(false);
    expect(ai.chat.stream?.events).toHaveProperty('found');
    expect(ai.chat.stream?.events).toHaveProperty('search');
  });
});
