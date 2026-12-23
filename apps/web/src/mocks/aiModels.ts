// The models an admin picks from, as OpenRouter lists them (a few real ones), and « Tester » for the
// assistant.
import { type AiInstanceSettingsData, type AiModel, type AiTestResult, ai } from '@plimail/contract';
import { mockRoute } from './settings/route.ts';

const byHour = (id: string, pricePerHour: number | null): AiModel => ({
  id,
  name: id,
  pricePerHour,
  priceIn: null,
  priceOut: null,
});
const byToken = (id: string, priceIn: number, priceOut: number): AiModel => ({
  id,
  name: id,
  pricePerHour: null,
  priceIn,
  priceOut,
});

export const transcriptionModels: AiModel[] = [
  byHour('openai/whisper-large-v3-turbo', 0.01199),
  byHour('cohere/transcribe-2-nano', 0.02999),
  byHour('mistralai/voxtral-mini-transcribe-3-0', 0.18),
  byHour('mistralai/voxtral-mini-transcribe-3-1', 0.18),
  byHour('openai/gpt-4o-mini-transcribe', null),
];
const chatModels: AiModel[] = [
  byToken('anthropic/claude-sonnet-5', 3, 15),
  byToken('mistralai/mistral-5-flash', 0.15, 0.6),
  byToken('mistralai/mistral-small-latest', 0.1, 0.3),
];

export const isOpenRouter = (address: string | null) => !!address?.includes('//openrouter.ai/');

/** What the providers answer in the tests: null for a success. */
export const testMock = { assistant: null as AiTestResult['reason'], calls: 0 };

export const aiModelHandlers = (
  instance: () => AiInstanceSettingsData,
  transcription: () => string | null,
) => [
  mockRoute(ai.listModels, ({ request }) => {
    const kind = new URL(request.url).searchParams.get('kind');
    if (kind === 'transcription') return { models: isOpenRouter(transcription()) ? transcriptionModels : [] };
    return { models: isOpenRouter(instance().baseUrl) ? chatModels : [] };
  }),
  mockRoute(ai.testInstance, () => {
    testMock.calls += 1;
    const i = instance();
    const model = i.model ?? i.providers.find((p) => p.id === i.provider)?.defaultModel ?? null;
    return { ok: testMock.assistant === null, model, ms: 640, reason: testMock.assistant };
  }),
];
