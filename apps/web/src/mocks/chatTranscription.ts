// Mock of the voice notes' speech-to-text settings (chatAdmin.getTranscription / updateTranscription), in memory.

import type { ChatTranscriptionSettings } from '@plimail/contract';
import { chatVoiceRoutes } from '@plimail/contract';
import { body, fail, mockRoute } from './settings/route.ts';

const [, getRoute, updateRoute] = chatVoiceRoutes;

type State = { baseUrl: string | null; model: string | null; hasKey: boolean };
let state: State = { baseUrl: null, model: null, hasKey: false };

export function resetTranscriptionMock() {
  state = { baseUrl: null, model: null, hasKey: false };
}

function view(): ChatTranscriptionSettings {
  return {
    ...state,
    defaultModel: 'whisper-1',
    via: state.baseUrl ? 'own' : 'instance',
    ready: true,
  };
}

export const chatTranscriptionHandlers = [
  mockRoute(getRoute, () => view()),
  mockRoute(updateRoute, async ({ request }) => {
    const b = await body<{ baseUrl?: string | null; model?: string | null; apiKey?: string | null }>(request);
    if (b.baseUrl && !/^https:\/\/[^/]*\.[^/]+/.test(b.baseUrl)) {
      return fail(400, 'The address must be an https URL on a public host', { code: 'invalid_base_url' });
    }
    if (b.baseUrl !== undefined) {
      if ((b.baseUrl || null) !== state.baseUrl) state.hasKey = false;
      state.baseUrl = b.baseUrl || null;
    }
    if (b.model !== undefined) state.model = b.model || null;
    if (b.apiKey !== undefined) state.hasKey = !!b.apiKey;
    return view();
  }),
];
