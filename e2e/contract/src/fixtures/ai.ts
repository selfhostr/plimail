import { asInvited } from './helpers.ts';
import { defineFixtures } from './types.ts';

const CHAT = 'the old /api/ai/chat had another shape and its own provider: ai.md#aichat';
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
    {
      // On the instance's account (no provider of one's own), its model is the admin's.
      name: "the instance's model is not the user's to set",
      body: { model: 'contract-model' },
      expectStatus: 403,
      legacySkip: NEW,
    },
  ],
  'ai.getInstance': [
    { name: 'admin', legacySkip: NEW },
    { name: 'not an admin', client: asInvited('ai'), expectStatus: 403, legacySkip: NEW },
  ],
  'ai.updateInstance': [
    {
      name: 'unknown provider',
      body: { provider: 'not-a-provider' },
      expectStatus: 400,
      legacySkip: NEW,
    },
    {
      name: 'not an admin',
      body: { allowPersonal: false },
      client: asInvited('ai'),
      expectStatus: 403,
      legacySkip: NEW,
    },
    {
      // Last, and closing personal accounts: whatever the run left, nothing becomes offered by this save.
      name: 'no personal accounts',
      body: { allowPersonal: false },
      phase: 'last',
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
  'ai.chat': [
    {
      name: 'off: nothing is sent',
      body: {
        messages: [{ role: 'user', content: 'Contract tests' }],
        context: { draft: { subject: '', text: '', to: [] }, replyTo: null },
      },
      headers: { accept: 'text/event-stream' },
      expectStatus: 403,
      legacySkip: CHAT,
    },
    {
      name: 'no message',
      body: { messages: [], context: { draft: { subject: '', text: '', to: [] }, replyTo: null } },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: CHAT,
    },
  ],
});
