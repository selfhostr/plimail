import { adminRoutes } from '@plimail/contract';
import { invitedUser, NO_ID, stored, v11EmptyCase } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const user2 = async (ctx: Ctx) => ({ id: (await invitedUser(ctx)).id });
/**
 * A second session of the admin, which has just confirmed who it is (`admin.backupReauth`): what the sensitive writes
 * ask for. The main one stays unconfirmed, for the refusals. The old backend asks for nothing there.
 */
const confirmedAdmin = async (ctx: Ctx) => {
  const client = (ctx.store.get('confirmedAdmin') as Ctx['http'] | undefined) ?? (await ctx.signIn());
  ctx.store.set('confirmedAdmin', client);
  await client.post('/api/admin/backup/confirm', { password: ctx.admin.password });
  return client;
};
const inviteEmail = (ctx: Ctx) => `invitee.${ctx.runId}@contract.plimail.test`;
const NEW_ADMIN = 'new route (#49, administration): the old backend has none';
const NEW_BACKUP =
  'new backup flow (specs/api/admin.md#adminbackupprepare): the old backend has no prepare step';
const v11 = 'V1.1-empty: the contract has the new answer, the old backend implements the route';

/** Fixtures of the admin routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'admin.listUsers': { query: { limit: '50', offset: '0' } },
  'admin.updateUser': { client: confirmedAdmin, params: user2, body: { recoveryEmail: null } },
  // Answers ok even when the user has no two-factor.
  'admin.disableUserTotp': { client: confirmedAdmin, params: user2 },
  'admin.setUserPassword': {
    client: confirmedAdmin,
    params: user2,
    body: { password: 'user2-password-changed' },
  },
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
  'admin.getAuthEvents': [
    { name: 'failures', query: { kind: 'failed' }, legacySkip: NEW_ADMIN },
    {
      name: 'unknown kind',
      query: { kind: 'x' },
      invalidInput: true,
      expectStatus: 400,
      legacySkip: NEW_ADMIN,
    },
  ],
  'admin.exportAuthEvents': [
    { name: 'csv', query: { separator: 'semicolon', kind: 'admin' }, legacySkip: NEW_ADMIN },
    { name: 'json', query: { format: 'json' }, legacySkip: NEW_ADMIN },
    {
      name: 'unknown format',
      query: { format: 'xls' },
      invalidInput: true,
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
    client: confirmedAdmin,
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
      .filter((r) => /^admin\.\w+OidcProvider$/.test(r.id) && r.id !== 'admin.listOidcProviders')
      .map((r) => [r.id, v11EmptyCase(r, v11)]),
  ),
  // Backup: only the answers before the admin confirms (no backup of the lab is made or restored here).
  'admin.backupReauth': {},
  'admin.backupConfirm': {
    name: 'wrong password',
    body: { password: 'not-the-admin-password' },
    expectStatus: 400,
  },
  'admin.backupCheck': { query: { scope: 'setup' }, expectStatus: 403 },
  'admin.backupPrepare': { body: { includeSecrets: false }, expectStatus: 403, legacySkip: NEW_BACKUP },
  'admin.backupDownload': { query: { token: 'unknown' }, expectStatus: 404, legacySkip: NEW_BACKUP },
  'admin.backupRestore': {
    query: { dryRun: '1' },
    raw: { bytes: new Uint8Array([0x1f, 0x8b]), type: 'application/gzip' },
    expectStatus: 403,
  },
});
