import { asInvited, invitedUser, NO_ID } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const NEWCONV = 'new route: the old backend keeps no chat history (ai.md#conversations)';
const NEWFILE = 'new route: the old backend takes no file in its assistant (ai.md#files)';
/** A conversation of the admin made for the case itself, so that the order of the cases does not matter. */
const saved = async (ctx: Ctx) => {
  const res = await ctx.http.post('/api/ai/conversations', {
    messages: [{ role: 'user', content: 'Contract tests' }],
  });
  if (res.status !== 200) throw new Error(`saving a conversation answered ${res.status}`);
  ctx.store.set('ai:conversation', (res.body as { id: string }).id);
};
const savedId = (ctx: Ctx) => ({ id: String(ctx.store.get('ai:conversation')) });
const assistantOff = async (ctx: Ctx) => {
  const user = await invitedUser(ctx, 'aihistory');
  const res = await ctx.http.patch(`/api/admin/users/${user.id}`, { aiEnabled: false });
  if (res.status !== 200) throw new Error(`turning the assistant off answered ${res.status}`);
};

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
  // Never as the admin: a server with an account would send a real request.
  'ai.testInstance': [{ name: 'not an admin', client: asInvited('ai'), expectStatus: 403, legacySkip: NEW }],
  'ai.listModels': [
    { name: 'chat', query: { kind: 'chat' }, legacySkip: NEW },
    { name: 'unknown kind', query: { kind: 'x' }, invalidInput: true, expectStatus: 400, legacySkip: NEW },
    {
      name: 'not an admin',
      query: { kind: 'chat' },
      client: asInvited('ai'),
      expectStatus: 403,
      legacySkip: NEW,
    },
  ],
  // A file joined to a question: refused before anything is read or kept while the assistant is off.
  'ai.uploadFile': [
    {
      name: 'off: nothing is kept',
      raw: { bytes: Uint8Array.from(Buffer.from('Contract tests')), type: 'text/plain' },
      headers: { 'x-filename': 'contract.txt' },
      expectStatus: 403,
      legacySkip: NEWFILE,
    },
  ],
  'ai.deleteFile': [
    { name: 'unknown', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEWFILE },
    { name: 'malformed id', params: { id: 'not-an-id' }, expectStatus: 404, legacySkip: NEWFILE },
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
  'ai.listConversations': { legacySkip: NEWCONV },
  'ai.createConversation': [
    {
      name: 'saved',
      body: {
        messages: [
          { role: 'user', content: 'Contract tests' },
          { role: 'assistant', content: 'Fine' },
        ],
      },
      legacySkip: NEWCONV,
    },
    {
      name: 'no message',
      body: { messages: [] },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEWCONV,
    },
    {
      name: 'assistant turned off for the user by an admin',
      body: { messages: [{ role: 'user', content: 'Contract tests' }] },
      client: asInvited('aihistory'),
      before: assistantOff,
      expectStatus: 403,
      legacySkip: NEWCONV,
    },
  ],
  'ai.getConversation': [
    {
      name: 'saved one',
      params: savedId,
      before: saved,
      legacySkip: NEWCONV,
    },
    { name: 'unknown', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEWCONV },
  ],
  'ai.updateConversation': [
    {
      name: 'saved one',
      params: savedId,
      before: saved,
      body: { messages: [{ role: 'user', content: 'Contract tests, again' }] },
      legacySkip: NEWCONV,
    },
    {
      name: 'no message',
      params: { id: NO_ID },
      body: { messages: [] },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEWCONV,
    },
    {
      name: 'assistant turned off for the user by an admin',
      params: { id: NO_ID },
      body: { messages: [{ role: 'user', content: 'Contract tests' }] },
      client: asInvited('aihistory'),
      before: assistantOff,
      expectStatus: 403,
      legacySkip: NEWCONV,
    },
    {
      name: 'unknown',
      params: { id: NO_ID },
      body: { messages: [{ role: 'user', content: 'Contract tests' }] },
      expectStatus: 404,
      legacySkip: NEWCONV,
    },
  ],
  'ai.deleteConversation': [
    { name: 'unknown', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEWCONV },
    {
      name: 'saved one',
      params: savedId,
      before: saved,
      legacySkip: NEWCONV,
    },
  ],
  'ai.deleteConversations': { phase: 'last', legacySkip: NEWCONV },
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
