import { defineFixtures } from './types.ts';

const NEW = 'new route: the old backend has no per-user AI settings (its AI routes are V1.1-empty, ai.md)';

/**
 * Fixtures of the AI assistant routes, by route id. See e2e/README.md. The backend under test runs without
 * `AI_PROVIDERS`: the assistant is off, so these cases prove the off path and never reach a provider.
 */
export default defineFixtures({
  'ai.getSettings': { legacySkip: NEW },
  'ai.updateSettings': [
    { name: 'target language', body: { translateTo: 'fr' }, legacySkip: NEW },
    {
      name: 'cannot be turned on where nothing is offered',
      body: { enabled: true },
      expectStatus: 400,
      legacySkip: NEW,
    },
  ],
  'ai.run': [
    {
      name: 'off: nothing is sent',
      body: { action: 'improve', text: 'Contract tests' },
      headers: { accept: 'text/event-stream, application/json' },
      expectStatus: 403,
      legacySkip: NEW,
    },
    {
      name: 'unknown action',
      body: { action: 'not-an-action' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW,
    },
  ],
});
