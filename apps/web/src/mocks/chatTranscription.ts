// Mock of the voice notes' speech-to-text settings (chatAdmin.getTranscription and its test), in memory. Without an
// address of its own it runs on the assistant's account, as on the server.

import type { ChatTranscriptionSettings } from '@plimail/contract';
import { chatVoiceRoutes } from '@plimail/contract';
import { aiInstance } from './aiFixtures.ts';
import { aiModelHandlers, isOpenRouter } from './aiModels.ts';
import { body, fail, mockRoute } from './settings/route.ts';

const [, getRoute, updateRoute, testRoute] = chatVoiceRoutes;

type State = { baseUrl: string | null; model: string | null; hasKey: boolean; off: boolean };
const initial: State = { baseUrl: null, model: null, hasKey: false, off: false };
let state: State = { ...initial };
/** The bodies of the updates, in order. */
export const transcriptionPuts: Record<string, unknown>[] = [];

export function resetTranscriptionMock() {
  state = { ...initial };
  transcriptionPuts.length = 0;
}

const address = () => state.baseUrl ?? aiInstance().baseUrl;

function view(): ChatTranscriptionSettings {
  return {
    ...state,
    defaultModel: isOpenRouter(address()) ? 'mistralai/voxtral-mini-transcribe-3-1' : 'whisper-1',
    via: state.off ? null : state.baseUrl ? 'own' : 'instance',
    shared: 'instance',
    ready: !state.off,
  };
}

/** As the services do: Cohere's models refuse what the apps record, and OpenRouter then asks another. */
function heard(model: string, format: 'm4a' | 'webm') {
  const refused = model.startsWith('cohere/');
  return {
    format,
    ok: true,
    model: refused ? 'openai/whisper-large-v3-turbo' : model,
    ms: format === 'm4a' ? 910 : 1240,
    reason: refused ? ('format' as const) : null,
  };
}

export const chatTranscriptionHandlers = [
  ...aiModelHandlers(aiInstance, address),
  mockRoute(testRoute, () => {
    const model = state.model ?? view().defaultModel;
    return { ok: true, model, reason: null, formats: [heard(model, 'm4a'), heard(model, 'webm')] };
  }),
  mockRoute(getRoute, () => view()),
  mockRoute(updateRoute, async ({ request }) => {
    const b = await body<{
      baseUrl?: string | null;
      model?: string | null;
      apiKey?: string | null;
      off?: boolean;
    }>(request);
    transcriptionPuts.push(b);
    if (b.baseUrl && !/^https:\/\/[^/]*\.[^/]+/.test(b.baseUrl)) {
      return fail(400, 'The address must be an https URL on a public host', { code: 'invalid_base_url' });
    }
    if (b.baseUrl !== undefined) {
      if ((b.baseUrl || null) !== state.baseUrl) state.hasKey = false;
      state.baseUrl = b.baseUrl || null;
    }
    if (b.off !== undefined) state.off = b.off;
    if (b.model !== undefined) state.model = b.model || null;
    if (b.apiKey !== undefined) state.hasKey = !!b.apiKey;
    return view();
  }),
];
