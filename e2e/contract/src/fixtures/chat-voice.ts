import { invitedUser, NO_ID, stored } from './helpers.ts';
import { type Ctx, defineFixtures, type FixtureCase } from './types.ts';

/**
 * Fixtures of the chat voice notes (specs/api/chat-voice.md): new routes, the old backend has none. They run in the
 * write phase after the chat routes (chatVoiceRoutes sorts after chatRoutes), in the run's org, with the voice note
 * the upload fixture of chat.ts made (`chat:voice`). The run has no speech-to-text service nor assistant, so the
 * note is `unavailable`: the summary answers 409, never 200 (routes/chatVoice.test.ts covers the rest on a fake
 * provider).
 */
const NEW = 'new route (team chat voice notes): the old backend has none';
const w = <T extends FixtureCase>(c: T): T => ({ phase: 'write', legacySkip: NEW, ...c });

const teamId = (ctx: Ctx) => stored<string>(ctx, 'chat:team');
const asOutsider = async (ctx: Ctx) => (await invitedUser(ctx, 'chatoutsider')).client;

/** Sends the run's voice note once, and keeps the file id for the cases below. */
async function sentVoice(ctx: Ctx): Promise<string> {
  const id = stored<string>(ctx, 'chat:voice');
  if (!ctx.store.has('chat:voice-sent')) {
    const res = await ctx.http.post(`/api/chat/conversations/${teamId(ctx)}/messages`, {
      text: '',
      attachmentIds: [id],
    });
    if (res.status !== 201) throw new Error(`voice note send answered ${res.status}`);
    ctx.store.set('chat:voice-sent', true);
  }
  return id;
}

export default defineFixtures({
  'chat.summarizeVoice': [
    w({
      name: 'no transcription to summarise',
      before: async (ctx) => {
        await sentVoice(ctx);
      },
      params: (ctx) => ({ id: teamId(ctx), attachmentId: stored<string>(ctx, 'chat:voice') }),
      expectStatus: 409,
    }),
    w({
      name: 'unknown file',
      params: (ctx) => ({ id: teamId(ctx), attachmentId: NO_ID }),
      expectStatus: 404,
    }),
    w({
      name: 'not a member',
      client: asOutsider,
      params: (ctx) => ({ id: teamId(ctx), attachmentId: stored<string>(ctx, 'chat:voice') }),
      expectStatus: 404,
    }),
    w({
      name: 'malformed id',
      params: { id: 'not-an-id', attachmentId: NO_ID },
      invalidInput: true,
      expectStatus: 400,
    }),
  ],
  'chatAdmin.getTranscription': [
    { name: 'ok', legacySkip: NEW },
    { name: 'not an instance admin', client: asOutsider, expectStatus: 403, legacySkip: NEW },
  ],
  'chatAdmin.updateTranscription': [
    w({ name: 'ok', body: { model: 'whisper-1' } }),
    w({ name: 'not an https address', body: { baseUrl: 'http://stt.example.test/v1' }, expectStatus: 400 }),
    w({ name: 'back to the defaults', body: { baseUrl: null, model: null, apiKey: null } }),
    w({ name: 'not an instance admin', client: asOutsider, body: { model: 'x' }, expectStatus: 403 }),
  ],
  // Never as the admin: a server with an account would send a real request.
  'chatAdmin.testTranscription': [
    w({ name: 'not an instance admin', client: asOutsider, expectStatus: 403 }),
  ],
});
