import { asInvited, confirmedAdmin, INVITED_PASSWORD, invitedUser, NO_ID } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

/**
 * Fixtures of the personal API token routes (specs/api/api-tokens.md). The old backend implements them with
 * other scopes (`read`, `organize`, `draft`), so they run against the new backend only.
 */
const NEW = 'scopes of the new backend (mail:read...): the old backend has its own';

/** Turns the switch of the instance on or off (off on a fresh backend). */
const setTokens = async (ctx: Ctx, enabled: boolean) => {
  const res = await (await confirmedAdmin(ctx)).patch('/api/admin/settings', { api_tokens_enabled: enabled });
  if (res.status !== 200) throw new Error(`admin.updateSettings answered ${res.status}`);
};

const request = (ctx: Ctx, name: string, password = ctx.admin.password) => ({
  name: `contract ${name} ${ctx.runId}`,
  scopes: ['mail:read'],
  expiresInDays: 7,
  password,
});

/** A new token, of the admin unless `http` is somebody else: `{ token, id }`. */
async function newToken(
  ctx: Ctx,
  name: string,
  http = ctx.http,
  password = ctx.admin.password,
): Promise<{ token: string; id: string }> {
  await setTokens(ctx, true);
  const res = await http.post('/api/api-tokens', request(ctx, name, password));
  const body = res.body as { token?: string; apiToken?: { id?: string } };
  if (res.status !== 201 || !body.token || !body.apiToken?.id) {
    throw new Error(`apiTokens.create answered ${res.status}`);
  }
  return { token: body.token, id: body.apiToken.id };
}

export default defineFixtures({
  'apiTokens.list': { name: 'ok', legacySkip: NEW },
  'apiTokens.self': [
    {
      name: 'with a token',
      anonymous: true,
      headers: async (ctx) => ({ authorization: `Bearer ${(await newToken(ctx, 'self')).token}` }),
      legacySkip: NEW,
    },
    { name: 'without a token', anonymous: true, expectStatus: 401, legacySkip: NEW },
  ],
  'apiTokens.create': [
    {
      name: 'turned off',
      before: (ctx) => setTokens(ctx, false),
      body: (ctx) => request(ctx, 'off'),
      expectStatus: 403,
      legacySkip: NEW,
    },
    {
      name: 'ok',
      before: (ctx) => setTokens(ctx, true),
      body: (ctx) => request(ctx, 'ok'),
      legacySkip: NEW,
    },
    {
      name: 'wrong password',
      body: (ctx) => request(ctx, 'wrong', 'not-the-password'),
      expectStatus: 400,
      legacySkip: NEW,
    },
  ],
  'apiTokens.revoke': [
    { name: 'unknown token', params: { id: NO_ID }, expectStatus: 404, legacySkip: NEW },
    {
      // By a user whose password never changed: auth.changePassword (write phase) dropped the admin's tokens, and a
      // password that is new confirms no other for an hour (specs/api/api-tokens.md).
      name: 'own token',
      client: asInvited('tokens'),
      params: async (ctx) => {
        const { client } = await invitedUser(ctx, 'tokens');
        return { id: (await newToken(ctx, 'revoke', client, INVITED_PASSWORD)).id };
      },
      legacySkip: NEW,
    },
  ],
});
