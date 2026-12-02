// The assistant routes of `screens/ai/contract.ts` (requested on #49), mocked: settings kept in memory,
// answers streamed word by word as the server would. Two questions stand in for the provider's failures:
// "quota" answers 429 `ai_quota`, "panne" 502 `ai_unreachable`.
import { route } from '@plimail/client';
import { HttpResponse, http } from 'msw';
import { type AiResult, type AiSettingsData, ai } from '../screens/ai/contract.ts';

const providers: AiSettingsData['providers'] = [
  { id: 'ollama', label: 'Ollama', local: true, needsKey: false, needsBaseUrl: true },
  { id: 'mistral', label: 'Mistral AI', local: false, needsKey: true, needsBaseUrl: false },
  { id: 'openai', label: 'OpenAI', local: false, needsKey: true, needsBaseUrl: false },
  { id: 'anthropic', label: 'Anthropic', local: false, needsKey: true, needsBaseUrl: false },
];

const initial: AiSettingsData = {
  enabled: true,
  provider: 'mistral',
  model: null,
  baseUrl: null,
  hasKey: true,
  translateTo: 'en',
  providers,
};

let settings: AiSettingsData = { ...initial };
/** Pause between two streamed pieces. Tests set 0. */
let pace = 25;

export function resetAiMock(overrides: Partial<AiSettingsData> = {}, paceMs = 25) {
  settings = { ...initial, ...overrides };
  pace = paceMs;
  createdEvents.length = 0;
}

/** Bodies of `calendar.createEvent` the event proposal sent, newest last. */
export const createdEvents: unknown[] = [];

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
  http.post(`*${route('calendar.createEvent').path}`, async ({ request }) => {
    createdEvents.push(await request.json());
    return HttpResponse.json({ ok: true, eventId: crypto.randomUUID() });
  }),
  http.get(`*${ai.getSettings.path}`, () => HttpResponse.json(settings)),
  http.put(`*${ai.updateSettings.path}`, async ({ request }) => {
    const patch = (await request.json()) as Partial<AiSettingsData> & { apiKey?: string | null };
    const { apiKey, ...rest } = patch;
    if (rest.provider && !providers.some((p) => p.id === rest.provider)) {
      return HttpResponse.json({ error: 'Unknown provider', code: 'invalid_provider' }, { status: 400 });
    }
    settings = { ...settings, ...rest, providers };
    if (apiKey !== undefined) settings.hasKey = apiKey !== null && apiKey !== '';
    return HttpResponse.json(settings);
  }),
  http.post(`*${ai.run.path}`, async ({ request }) => {
    const b = (await request.json()) as Body;
    if (!settings.enabled) {
      return HttpResponse.json({ error: 'The assistant is off', code: 'ai_disabled' }, { status: 403 });
    }
    const provider = providers.find((p) => p.id === settings.provider);
    if (!provider || (provider.needsKey && !settings.hasKey)) {
      return HttpResponse.json({ error: 'No provider', code: 'ai_not_configured' }, { status: 409 });
    }
    const prompt = b.options?.prompt?.trim().toLowerCase();
    if (prompt === 'quota') {
      return HttpResponse.json(
        { error: 'Quota exceeded', code: 'ai_quota', retryAfter: 600 },
        { status: 429 },
      );
    }
    if (prompt === 'panne') {
      return HttpResponse.json({ error: 'Provider unreachable', code: 'ai_unreachable' }, { status: 502 });
    }
    const result = resultOf(b);
    const wantsStream = (request.headers.get('accept') ?? '').includes('text/event-stream');
    if (wantsStream && result.text) return stream(result);
    if (pace) await wait(pace * 8);
    return HttpResponse.json(result);
  }),
];
