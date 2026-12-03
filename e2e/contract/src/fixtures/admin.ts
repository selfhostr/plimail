import { adminRoutes } from '@plimail/contract';
import { invitedUser, NO_ID, stored, v11EmptyCase } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const user2 = async (ctx: Ctx) => ({ id: (await invitedUser(ctx)).id });
const inviteEmail = (ctx: Ctx) => `invitee.${ctx.runId}@contract.plimail.test`;
const NEW_ADMIN = 'new route (#49, administration): the old backend has none';
const v11 = 'V1.1-empty: the contract has the new answer, the old backend implements the route';

/** Fixtures of the admin routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'admin.listUsers': { query: { limit: '50', offset: '0' } },
  'admin.updateUser': { params: user2, body: { recoveryEmail: null } },
  // Answers ok even when the user has no two-factor.
  'admin.disableUserTotp': { params: user2 },
  'admin.setUserPassword': { params: user2, body: { password: 'user2-password-changed' } },
  'admin.createUser': [
    {
      name: 'ok',
      phase: 'write',
      body: (ctx) => ({ username: `made.${ctx.runId}`, password: 'made-user-password-1' }),
      after: (ctx, body) => {
        ctx.store.set('madeUser', (body as { user: { id: string } }).user.id);
      },
      legacySkip: NEW_ADMIN,
    },
    {
      name: 'taken',
      phase: 'write',
      body: (ctx) => ({ username: `made.${ctx.runId}`, password: 'made-user-password-1' }),
      expectStatus: 409,
      legacySkip: NEW_ADMIN,
    },
    {
      name: 'weak password',
      phase: 'write',
      body: (ctx) => ({ username: `weak.${ctx.runId}`, password: 'x' }),
      expectStatus: 400,
      legacySkip: NEW_ADMIN,
    },
  ],
  'admin.revokeUserSessions': [
    {
      name: 'unknown',
      phase: 'write',
      params: { id: NO_ID },
      expectStatus: 404,
      legacySkip: NEW_ADMIN,
    },
    {
      name: 'yourself',
      phase: 'write',
      params: (ctx) => ({ id: ctx.admin.id }),
      expectStatus: 400,
      legacySkip: NEW_ADMIN,
    },
    {
      name: 'ok',
      phase: 'write',
      params: async (ctx) => ({ id: stored<string>(ctx, 'madeUser') }),
      legacySkip: NEW_ADMIN,
    },
  ],
  'admin.listUserIdentities': { params: (ctx) => ({ id: ctx.admin.id }) },
  'admin.unlinkUserIdentity': {
    name: 'unknown',
    params: (ctx) => ({ id: ctx.admin.id, identityId: NO_ID }),
    expectStatus: 404,
  },
  'admin.deleteUser': { params: user2 },
  // The lab needs these on (bootstrap set them already): setting them again changes nothing.
  'admin.updateSettings': {
    body: { allow_private_hosts: true, allow_insecure_tls: true, allow_nonstandard_ports: true },
  },
  'admin.createInvite': { body: (ctx) => ({ email: inviteEmail(ctx) }) },
  'admin.deleteInvite': {
    params: async (ctx) => {
      const list = await ctx.http.get('/api/admin/invites');
      const invites = (list.body as { invites?: { id: string; email: string }[] }).invites ?? [];
      const invite = invites.find((i) => i.email === inviteEmail(ctx));
      if (!invite) throw new Error('the invite made by admin.createInvite is not listed');
      return { id: invite.id };
    },
  },
  // System email through the lab's Mailpit: the test message stays in Mailpit.
  'admin.saveSystemEmail': {
    body: (ctx) => ({
      host: ctx.env.mail.host,
      port: ctx.env.mail.smtpPort,
      tls: 'none',
      user: 'system',
      pass: 'system',
      fromName: 'Plimail contract tests',
      fromEmail: 'system@contract.plimail.test',
    }),
  },
  'admin.testSystemEmail': {},
  'admin.deleteSystemEmail': {},
  ...Object.fromEntries(
    adminRoutes
      .filter((r) => /^admin\.(\w+OidcProvider|backup\w+)$/.test(r.id) && r.id !== 'admin.listOidcProviders')
      .map((r) => [r.id, v11EmptyCase(r, v11)]),
  ),
  ...Object.fromEntries(
    adminRoutes
      .filter((r) => /^admin\.(\w+OidcProvider|backup\w+)$/.test(r.id) && r.id !== 'admin.listOidcProviders')
      .map((r) => [r.id, v11EmptyCase(r, v11)]),
  ),
});
