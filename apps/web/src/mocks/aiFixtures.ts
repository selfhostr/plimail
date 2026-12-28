// The assistant routes of `@plimail/contract` (specs/api/ai.md), mocked: settings kept in memory, answers
// streamed word by word as the server would. Questions stand in for failures: "quota" answers 429
// `ai_quota` (retryAfter 90), "panne" 502 `ai_unreachable`, "refus" 502 `ai_provider_error`.

import { route } from '@plimail/client';
import {
  type AiConversation,
  type AiInstanceSettingsData,
  type AiResult,
  type AiSettingsData,
  type AiStoredMessage,
  ai,
} from '@plimail/contract';
import { HttpResponse, http } from 'msw';
import { uuid } from '../app/uuid.ts';
import { createOnceFor } from './createKeys.ts';

const providers: AiSettingsData['providers'] = [
  { id: 'ollama', label: 'Ollama', local: true, needsKey: false, needsBaseUrl: true, defaultModel: null },
  {
    id: 'openai-compatible',
    label: 'Compatible OpenAI',
    local: false,
    needsKey: true,
    needsBaseUrl: true,
    defaultModel: null,
  },
  {
    id: 'mistral',
    label: 'Mistral AI',
    local: false,
    needsKey: true,
    needsBaseUrl: false,
    defaultModel: 'mistral-small-latest',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    local: false,
    needsKey: true,
    needsBaseUrl: false,
    defaultModel: 'claude-opus-5-5',
  },
];

function stored(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** The browser mock reads these once, so a capture can show the administrator's switch (users.ai_enabled)... */
const adminOff = stored('plimail.mock.aiAdminOff') === '1';
/** ...and who transcribes the voice notes. */
const voiceNotes = stored('plimail.mock.voiceNotes');

const initial: AiSettingsData = {
  enabled: !adminOff,
  source: 'personal',
  instance: null,
  provider: 'mistral',
  model: null,
  baseUrl: null,
  hasKey: true,
  translateTo: 'en',
  ...(voiceNotes && { voiceNotes: { label: voiceNotes, local: false } }),
  providers: adminOff ? [] : providers,
};

let settings: AiSettingsData = { ...initial };

/** The instance's account as an admin sees it: from the environment, Mistral without a key yet. */
const initialInstance: AiInstanceSettingsData = {
  provider: 'mistral',
  baseUrl: null,
  model: null,
  hasKey: false,
  allowPersonal: true,
  dailyLimit: 300,
  fromEnvironment: true,
  ready: false,
  providers,
  personalProviders: providers.map((p) => p.id),
};
let instance: AiInstanceSettingsData = { ...initialInstance };

/** What the users see of the instance's account and their own, after an admin's change. */
function applyInstance() {
  const p = providers.find((x) => x.id === instance.provider);
  instance.ready = Boolean(
    p &&
      (!p.needsBaseUrl || instance.baseUrl) &&
      (instance.model ?? p.defaultModel) &&
      (!p.needsKey || instance.hasKey),
  );
  const userAllowed = !adminOff;
  settings.instance =
    p && instance.ready && userAllowed
      ? { provider: p.id, label: p.label, model: instance.model ?? p.defaultModel ?? '', local: p.local }
      : null;
  settings.providers = instance.allowPersonal && userAllowed ? providers : [];
  settings.source = settings.provider && settings.providers.length > 0 ? 'personal' : 'instance';
}

/** The instance's account as it is now: the transcription may run on it (chatTranscription.ts). */
export const aiInstance = () => instance;

const available = () => settings.instance !== null || settings.providers.length > 0;
/** Pause between two streamed pieces. Tests set 0. */
let pace = 25;

export function resetAiMock(
  overrides: Partial<AiSettingsData> = {},
  paceMs = 25,
  instanceOverrides: Partial<AiInstanceSettingsData> = {},
) {
  settings = { ...initial, ...overrides };
  settings.source =
    overrides.source ?? (settings.provider && settings.providers.length > 0 ? 'personal' : 'instance');
  instance = { ...initialInstance, ...instanceOverrides };
  pace = paceMs;
  createdEvents.length = 0;
  savedConversations.clear();
}

/** Bodies of `calendar.createEvent` the event proposal sent, newest last. */
export const createdEvents: unknown[] = [];

/** The saved chat conversations (ai.listConversations and the others), in memory, newest updated last. */
export const savedConversations = new Map<string, AiConversation>();
const titleOf = (messages: AiStoredMessage[]) => {
  const t = (messages.find((m) => m.role === 'user')?.content ?? '').replace(/\s+/g, ' ').trim();
  return [...t].length > 60 ? `${[...t].slice(0, 59).join('').trimEnd()}…` : t || '…';
};
const notFound = () => HttpResponse.json({ error: 'Conversation not found' }, { status: 404 });

export function aiSettings(): AiSettingsData {
  return settings;
}

function at(days: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, minute, 0, 0);
  return d;
}

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const texts: Record<string, (body: Body) => string> = {
  summarize: () =>
    [
      '• Mathieu a relu la PR du shadow run : les garde-fous de démarrage sont bons.',
      '• Il lui reste deux remarques, sur le rôle en lecture seule et sur le désabonnement.',
      '• Il propose de lancer le shadow run ce soir si tu valides.',
    ].join('\n'),
  reply: () =>
    [
      'Salut Mathieu,',
      '',
      'Merci pour la relecture. Je regarde tes deux remarques, le rôle en lecture seule et le désabonnement, cet après-midi.',
      '',
      'Si tout est bon, on lance le shadow run ce soir.',
      '',
      'Noé',
    ].join('\n'),
  translate: (b) =>
    b.options?.language === 'de'
      ? 'Hallo,\n\nich habe den PR für den Shadow Run gelesen. Die Startschutzmaßnahmen sind gut, ich habe noch zwei Anmerkungen zur Nur-Lese-Rolle und zur Abmeldung.\n\nWir können ihn heute Abend starten, wenn du einverstanden bist.\n\nMathieu'
      : 'Hi,\n\nI reviewed the shadow run PR. The startup safeguards are good, I still have two comments on the read-only role and on unsubscribing.\n\nWe can launch it tonight if you approve on your side.\n\nMathieu',
  ask: (b) =>
    `Tu demandes : « ${b.options?.prompt ?? ''} ». D'après le mail, Mathieu attend ta validation pour lancer le shadow run ce soir.`,
  improve: () =>
    "Salut Mathieu,\n\nC'est validé de mon côté : je lance le shadow run ce soir sur la VM de build, en lecture seule. Je publierai les mesures sur #49 après une heure de fonctionnement.\n\nNoé",
  shorten: () =>
    'Salut Mathieu,\n\nValidé : je lance le shadow run ce soir, en lecture seule. Mesures sur #49 dans une heure.\n\nNoé',
  fix: (b) => b.text ?? '',
  tone: (b) =>
    b.options?.tone === 'formal'
      ? 'Bonjour Mathieu,\n\nJe vous confirme mon accord : le shadow run sera lancé ce soir sur la VM de build, en lecture seule. Je publierai les mesures sur #49 après une heure.\n\nCordialement,\nNoé'
      : 'Hello Mathieu !\n\nTout est bon pour moi, je lance le shadow run ce soir sur la VM de build, en lecture seule. Je te mets les mesures sur #49 dans une heure.\n\nÀ plus,\nNoé',
  draft: (b) =>
    `Bonjour,\n\n${b.options?.prompt ? `${b.options.prompt.charAt(0).toUpperCase()}${b.options.prompt.slice(1)}.` : ''}\n\nBelle journée,\nNoé`,
};

type Body = {
  action: string;
  messageId?: string;
  text?: string;
  options?: { prompt?: string; language?: string; tone?: string; timeZone?: string };
};

function resultOf(b: Body): AiResult {
  const action = b.action as AiResult['action'];
  if (action === 'tasks') {
    return {
      action,
      text: '',
      tasks: [
        {
          summary: 'Répondre aux remarques sur le rôle en lecture seule',
          description: null,
          due: { value: ymd(at(0, 0)), dateOnly: true },
        },
        { summary: 'Vérifier le désabonnement', description: null, due: null },
        {
          summary: 'Lancer le shadow run G3',
          description: 'Sur la VM de build, en lecture seule.',
          due: { value: at(0, 20).toISOString(), dateOnly: false },
        },
      ],
    };
  }
  if (action === 'event') {
    return {
      action,
      text: '',
      event: {
        summary: 'Shadow run G3',
        start: at(0, 20).toISOString(),
        end: at(0, 21).toISOString(),
        allDay: false,
        location: 'VM de build',
        description: 'Lancement du shadow run, en lecture seule.',
      },
    };
  }
  return { action, text: (texts[action] ?? (() => ''))(b) };
}

/** https, a host that is not a local or private literal. */
function isPublicHttps(value: string): boolean {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:') return false;
    const h = u.hostname;
    return !(
      h === 'localhost' ||
      !h.includes('.') ||
      h.endsWith('.local') ||
      /^(10|127)\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    );
  } catch {
    return false;
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function stream(result: AiResult): Response {
  const enc = new TextEncoder();
  const pieces = result.text.match(/\S+\s*|\s+/g) ?? [];
  const body = new ReadableStream<Uint8Array>({
    async start(ctrl) {
      for (const p of pieces) {
        if (pace) await wait(pace);
        ctrl.enqueue(enc.encode(`event: delta\ndata: ${JSON.stringify({ text: p })}\n\n`));
      }
      ctrl.enqueue(enc.encode(`event: result\ndata: ${JSON.stringify(result)}\n\n`));
      ctrl.close();
    },
  });
  return new HttpResponse(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

export const aiHandlers = [
  http.get(`*${ai.listConversations.path}`, () =>
    HttpResponse.json({
      conversations: [...savedConversations.values()]
        .reverse()
        .map(({ id, title, updatedAt }) => ({ id, title, updatedAt })),
    }),
  ),
  http.post(`*${ai.createConversation.path}`, async ({ request }) => {
    const { messages } = (await request.json()) as { messages: AiStoredMessage[] };
    const c: AiConversation = {
      id: uuid(),
      title: titleOf(messages),
      updatedAt: new Date().toISOString(),
      messages,
    };
    savedConversations.set(c.id, c);
    return HttpResponse.json(c);
  }),
  http.delete(`*${ai.deleteConversations.path}`, () => {
    const deleted = savedConversations.size;
    savedConversations.clear();
    return HttpResponse.json({ deleted });
  }),
  http.get(`*${ai.getConversation.path}`, ({ params }) => {
    const c = savedConversations.get(String(params.id));
    return c ? HttpResponse.json(c) : notFound();
  }),
  http.put(`*${ai.updateConversation.path}`, async ({ params, request }) => {
    const c = savedConversations.get(String(params.id));
    if (!c) return notFound();
    const { messages } = (await request.json()) as { messages: AiStoredMessage[] };
    savedConversations.delete(c.id);
    const next = { ...c, messages, updatedAt: new Date().toISOString() };
    savedConversations.set(c.id, next);
    return HttpResponse.json(next);
  }),
  http.delete(`*${ai.deleteConversation.path}`, ({ params }) =>
    savedConversations.delete(String(params.id)) ? HttpResponse.json({ ok: true }) : notFound(),
  ),
  http.post(`*${route('calendar.createEvent').path}`, async ({ request }) => {
    const body = (await request.json()) as object;
    return createOnceFor(request, 'event', body, () => {
      createdEvents.push(body);
      const id = uuid();
      return { id, answer: { ok: true, eventId: id } };
    });
  }),
  http.get(`*${ai.getSettings.path}`, () => HttpResponse.json(settings)),
  http.get(`*${ai.getInstance.path}`, () => HttpResponse.json(instance)),
  http.put(`*${ai.updateInstance.path}`, async ({ request }) => {
    const patch = (await request.json()) as Partial<AiInstanceSettingsData> & { apiKey?: string | null };
    const { apiKey, ...rest } = patch;
    const moved =
      (rest.provider !== undefined && rest.provider !== instance.provider) ||
      (rest.baseUrl !== undefined && (rest.baseUrl || null) !== instance.baseUrl);
    instance = { ...instance, ...rest, fromEnvironment: false };
    if (moved) instance.hasKey = false;
    if (apiKey !== undefined) instance.hasKey = apiKey !== null && apiKey !== '';
    applyInstance();
    return HttpResponse.json(instance);
  }),
  http.put(`*${ai.updateSettings.path}`, async ({ request }) => {
    const patch = (await request.json()) as Partial<AiSettingsData> & { apiKey?: string | null };
    const { apiKey, ...rest } = patch;
    if (rest.provider && settings.providers.length === 0 && settings.instance) {
      return HttpResponse.json(
        { error: 'Personal accounts are not allowed', code: 'ai_personal_disabled' },
        { status: 403 },
      );
    }
    const toInstance =
      rest.provider === null || (rest.provider === undefined && settings.source === 'instance');
    if (toInstance && [rest.model, rest.baseUrl, apiKey].some((v) => typeof v === 'string' && v !== '')) {
      return HttpResponse.json(
        { error: "The instance's account is set by an administrator", code: 'ai_instance_managed' },
        { status: 403 },
      );
    }
    if (rest.provider && !settings.providers.some((p) => p.id === rest.provider)) {
      return HttpResponse.json({ error: 'Unknown provider', code: 'invalid_provider' }, { status: 400 });
    }
    if (rest.enabled && !available()) {
      return HttpResponse.json(
        { error: 'The assistant is not offered on this instance', code: 'ai_unavailable' },
        { status: 400 },
      );
    }
    if (typeof rest.baseUrl === 'string' && rest.baseUrl !== '' && !isPublicHttps(rest.baseUrl)) {
      return HttpResponse.json(
        { error: 'The address must be https and on a public host', code: 'invalid_base_url' },
        { status: 400 },
      );
    }
    // A key belongs to one provider at one address, as the server does.
    const moved =
      (rest.provider !== undefined && rest.provider !== settings.provider) ||
      (rest.baseUrl !== undefined && (rest.baseUrl || null) !== settings.baseUrl);
    settings = { ...settings, ...rest, providers: settings.providers, instance: settings.instance };
    settings.source = settings.provider && settings.providers.length > 0 ? 'personal' : 'instance';
    if (moved) settings.hasKey = false;
    if (apiKey !== undefined) settings.hasKey = apiKey !== null && apiKey !== '';
    return HttpResponse.json(settings);
  }),
  http.post(`*${ai.run.path}`, async ({ request }) => {
    const b = (await request.json()) as Body;
    if (!settings.enabled || !available()) {
      return HttpResponse.json({ error: 'The assistant is off', code: 'ai_disabled' }, { status: 403 });
    }
    const provider = settings.providers.find((p) => p.id === settings.provider);
    if (settings.source === 'instance' && !settings.instance) {
      return HttpResponse.json({ error: 'No provider', code: 'ai_not_configured' }, { status: 409 });
    }
    if (
      settings.source === 'personal' &&
      (!provider ||
        (provider.needsKey && !settings.hasKey) ||
        (provider.needsBaseUrl && !settings.baseUrl) ||
        (!settings.model && !provider.defaultModel))
    ) {
      return HttpResponse.json({ error: 'No provider', code: 'ai_not_configured' }, { status: 409 });
    }
    const prompt = b.options?.prompt?.trim().toLowerCase();
    if (prompt === 'quota') {
      return HttpResponse.json(
        { error: 'Quota exceeded', code: 'ai_quota', retryAfter: 90 },
        { status: 429 },
      );
    }
    if (prompt === 'panne') {
      return HttpResponse.json({ error: 'Provider unreachable', code: 'ai_unreachable' }, { status: 502 });
    }
    if (prompt === 'refus') {
      return HttpResponse.json({ error: 'Provider refused', code: 'ai_provider_error' }, { status: 502 });
    }
    const result = resultOf(b);
    const wantsStream = (request.headers.get('accept') ?? '').includes('text/event-stream');
    if (wantsStream && result.text) return stream(result);
    if (pace) await wait(pace * 8);
    return HttpResponse.json(result);
  }),
];
