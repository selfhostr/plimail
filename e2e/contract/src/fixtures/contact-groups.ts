import { NO_ID, stored } from './helpers.ts';
import { type Ctx, defineFixtures } from './types.ts';

const unknown = { name: 'unknown group', params: { id: NO_ID }, expectStatus: 404 } as const;
const group = (ctx: Ctx) => ({ id: stored<string>(ctx, 'contactGroup') });

/** The contact a group case adds, made once by the first one that needs it. */
async function ensureContact(ctx: Ctx): Promise<string> {
  const known = ctx.store.get('contactGroup:member') as string | undefined;
  if (known) return known;
  const res = await ctx.http.post('/api/contacts', {
    displayName: `Group member ${ctx.runId}`,
    emails: [{ value: `group.${ctx.runId}@contract.plimail.test` }],
  });
  const id = String((res.body as { id: string | number }).id);
  ctx.store.set('contactGroup:member', id);
  return id;
}

/** Fixtures of the contact-groups routes, by route id. See e2e/README.md. */
export default defineFixtures({
  'contactGroups.list': {},
  'contactGroups.suggest': [
    { query: { q: 'contract' } },
    { name: 'query too long', query: { q: 'q'.repeat(101) }, expectStatus: 400 },
  ],
  'contactGroups.create': [
    {
      expectStatus: 201,
      body: (ctx) => ({ name: `Contract ${ctx.runId}` }),
      after: (ctx, body) => {
        ctx.store.set('contactGroup', (body as { id: string }).id);
      },
    },
    { name: 'blank name', invalidInput: true, body: { name: '   ' }, expectStatus: 400 },
    {
      name: 'same name',
      body: (ctx) => ({ name: `CONTRACT ${ctx.runId}` }),
      expectStatus: 409,
    },
  ],
  'contactGroups.rename': [
    { params: group, body: (ctx) => ({ name: `Renamed ${ctx.runId}` }) },
    { name: 'blank name', invalidInput: true, params: group, body: { name: '' }, expectStatus: 400 },
    { ...unknown, body: { name: 'x' } },
    {
      name: 'name taken',
      before: async (ctx) => {
        await ctx.http.post('/api/contact-groups', { name: `Taken ${ctx.runId}` });
      },
      params: group,
      body: (ctx) => ({ name: `taken ${ctx.runId}` }),
      expectStatus: 409,
    },
  ],
  'contactGroups.addMembers': [
    {
      params: group,
      before: async (ctx) => {
        await ensureContact(ctx);
      },
      body: (ctx) => ({ contactIds: [stored<string>(ctx, 'contactGroup:member')] }),
    },
    { name: 'empty list', invalidInput: true, params: group, body: { contactIds: [] }, expectStatus: 400 },
    { ...unknown, body: { contactIds: [NO_ID] } },
    {
      name: 'unknown contact',
      params: group,
      body: { contactIds: [NO_ID] },
      expectStatus: 404,
    },
  ],
  // Need the group made in the write phase: run in the destroy phase (get first, then delete). The member goes
  // out in the write phase, right after it came in.
  'contactGroups.get': [
    { phase: 'destroy', params: group },
    { ...unknown, phase: 'destroy' },
  ],
  'contactGroups.removeMember': [
    {
      phase: 'write',
      params: (ctx) => ({ ...group(ctx), contactId: stored<string>(ctx, 'contactGroup:member') }),
      after: async (ctx) => {
        await ctx.http.request('DELETE', `/api/contacts/${stored<string>(ctx, 'contactGroup:member')}`);
      },
    },
    { name: 'unknown group', phase: 'write', params: { id: NO_ID, contactId: NO_ID }, expectStatus: 404 },
  ],
  'contactGroups.delete': [{ ...unknown }, { params: group }],
});
