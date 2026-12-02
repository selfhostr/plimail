// pnpm --filter @plimail/e2e-cutover rehearsal <phase>: the checks of cutover-check, split into phases so
// that deploy/cutover/rehearsal/run.sh can switch a production-shaped stack with the real cutover.sh and
// rollback.sh between them (dress rehearsal of G4, #26). Both backends answer on the same URL, as in
// production. State between phases lives in REHEARSAL_OUT (world.json, rewritten.json, schema-*.json).
//
//   seed           the old backend writes (writeLegacy) and gets two more mail accounts
//   snapshot NAME  schema and system_settings -> schema-NAME.json
//   forward        new backend: startup only added to the schema, reads everything, the 3 accounts sync
//   write-new      the new backend writes (writeNew)
//   reverse        old backend again: reads what the new one wrote, the 3 accounts still sync
//   again          new backend again, after the second cutover: sign-in and the 3 accounts sync
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { appendMessages } from '@plimail/e2e-har/imap-seed';
import { expectOk, HttpClient, short, waitForHealth } from './api.ts';
import { loadCutoverConfig } from './config.ts';
import { diffList, type SchemaSnapshot, snapshot } from './db.ts';
import { adminClient, liveMessage, readAll } from './read.ts';
import { Checks, renderReport } from './report.ts';
import { type Rewritten, readReverse, writeNew } from './reverse.ts';
import type { World } from './world.ts';
import { waitForMessages, writeLegacy } from './write.ts';

type Extra = { id: string; user: string; email: string; mids: string[] };
type State = World & { extraAccounts?: Extra[] };

const cfg = loadCutoverConfig();
const baseUrl = (process.env.REHEARSAL_URL || 'http://127.0.0.1:8097').replace(/\/$/, '');
const out = path.resolve(process.env.REHEARSAL_OUT || 'out/rehearsal');
const extraUsers = (process.env.REHEARSAL_EXTRA_USERS || 'u1,u2').split(',').filter(Boolean);
mkdirSync(out, { recursive: true });
const file = (name: string) => path.join(out, name);
const load = <T>(name: string): T => JSON.parse(readFileSync(file(name), 'utf8')) as T;
const save = (name: string, value: unknown) =>
  writeFileSync(file(name), `${JSON.stringify(value, null, 2)}\n`);
const log = (s: string) => process.stdout.write(`- ${s}\n`);
const checks = new Checks();
const [phase, arg] = process.argv.slice(2);
checks.phase = phase ?? '';

function mail(user: string, runId: string, key: string): { mid: string; raw: string } {
  const mid = `<rehearsal-${key}.${user}.${runId}@lab.test>`;
  const raw = [
    'From: Rehearsal Sender <sender@lab.test>',
    `To: ${user}@lab.test`,
    `Subject: [rehearsal ${runId}] ${user} ${key}`,
    `Message-ID: ${mid}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    `Message ${key} of ${user}.`,
    '',
  ].join('\r\n');
  return { mid, raw };
}

/** Two more mail accounts for the admin, three messages each, the first one starred. */
async function addAccounts(world: State): Promise<void> {
  const http = new HttpClient(baseUrl);
  http.jar.store(world.legacyCookie.split('; '));
  world.extraAccounts = [];
  for (const user of extraUsers) {
    const msgs = ['a', 'b', 'c'].map((k) => mail(user, world.runId, k));
    await appendMessages({
      host: '127.0.0.1',
      port: cfg.imapPort,
      user,
      password: cfg.mailPassword,
      empty: ['INBOX'],
      messages: msgs.map((m) => m.raw),
    });
    const created = expectOk(
      `account ${user}`,
      await http.post('/api/accounts', {
        name: `Rehearsal ${user}`,
        email_address: `${user}@lab.test`,
        imap_host: cfg.mailHost,
        imap_port: cfg.imapPort,
        smtp_host: cfg.mailHost,
        smtp_port: cfg.smtpPort,
        smtp_tls: 'none',
        auth_user: user,
        auth_pass: cfg.mailPassword,
      }),
    );
    const id = String((created.body as { id: string }).id);
    const rows = await waitForMessages(
      http,
      id,
      msgs.map((m) => m.mid),
    );
    expectOk(
      `star ${user}`,
      await http.request('PATCH', `/api/mail/messages/${rows.get(msgs[0]?.mid ?? '')}/star`, {
        json: { starred: true },
      }),
    );
    world.extraAccounts.push({ id, user, email: `${user}@lab.test`, mids: msgs.map((m) => m.mid) });
    log(`account ${user}: 3 messages synced, one starred`);
  }
}

/** Every account of the admin is listed, its messages are there, the star kept, and new mail arrives. */
async function checkAccounts(world: State, http: HttpClient, label: string): Promise<void> {
  const accounts = await http.get('/api/accounts');
  const listed = ((accounts.body as { id: string }[] | undefined) ?? []).map((a) => a.id);
  const wanted = [world.account.id, ...(world.extraAccounts ?? []).map((a) => a.id)];
  checks.add(
    'accounts',
    `${label}: the ${wanted.length} mail accounts are listed`,
    wanted.every((id) => listed.includes(id)) ? 'pass' : 'fail',
    `listed ${listed.length}`,
  );
  for (const extra of world.extraAccounts ?? []) {
    await checks.run(
      'accounts',
      `${label}: ${extra.user} keeps its messages and star, new mail arrives`,
      async () => {
        const rows = await waitForMessages(http, extra.id, extra.mids, 90_000);
        const list = await http.get('/api/mail/messages', {
          query: { accountId: extra.id, folder: 'INBOX', limit: 200 },
        });
        const msgs = (list.body as { messages?: { id: string; is_starred?: boolean }[] }).messages ?? [];
        const first = msgs.find((m) => m.id === rows.get(extra.mids[0] ?? ''));
        if (!first?.is_starred) return `star lost: ${short(first)}`;
        const live = mail(extra.user, world.runId, `live-${label}`);
        await appendMessages({
          host: '127.0.0.1',
          port: cfg.imapPort,
          user: extra.user,
          password: cfg.mailPassword,
          messages: [live.raw],
        });
        await waitForMessages(http, extra.id, [live.mid], 90_000);
        return true;
      },
    );
  }
}

function report(name: string): void {
  const text = renderReport(checks.list, { phase: name, url: baseUrl, date: new Date().toISOString() });
  writeFileSync(file(`report-${name}.md`), text);
  process.stdout.write(`\n${text}\nreport: ${file(`report-${name}.md`)}\n`);
}

let fatal: unknown;
try {
  await waitForHealth(baseUrl, 30_000);
  switch (phase) {
    case 'seed': {
      const world: State = await writeLegacy(cfg, baseUrl, log);
      await addAccounts(world);
      save('world.json', world);
      break;
    }
    case 'snapshot':
      if (!arg) throw new Error('snapshot needs a name');
      save(`schema-${arg}.json`, await snapshot(cfg));
      break;
    case 'forward': {
      const before = load<SchemaSnapshot>('schema-old.json');
      const after = await snapshot(cfg);
      save('schema-new.json', after);
      const columns = diffList(before.columns, after.columns);
      const indexes = diffList(before.indexes, after.indexes);
      const settings = diffList(before.settings, after.settings);
      checks.add(
        'schema',
        'new backend startup: only additive changes',
        columns.removed.length || indexes.removed.length ? 'fail' : 'pass',
        `columns added ${columns.added.length}, removed ${columns.removed.length}; indexes added ${indexes.added.length}, removed ${indexes.removed.length}`,
      );
      checks.add(
        'schema',
        'new backend startup: no system_settings row changed',
        settings.removed.length ? 'fail' : 'pass',
        settings.removed.join(', ') || undefined,
      );
      const world = load<State>('world.json');
      await readAll(cfg, baseUrl, world, checks, { consume: true, label: 'forward' });
      await checkAccounts(world, await adminClient(baseUrl, world), 'new');
      save('world.json', world);
      break;
    }
    case 'write-new': {
      const world = load<State>('world.json');
      save('rewritten.json', await writeNew(cfg, baseUrl, world, log));
      save('world.json', world);
      break;
    }
    case 'reverse': {
      const world = load<State>('world.json');
      await readReverse(cfg, baseUrl, world, load<Rewritten>('rewritten.json'), checks);
      await checkAccounts(world, await adminClient(baseUrl, world), 'old-after-rollback');
      save('world.json', world);
      break;
    }
    case 'again': {
      const world = load<State>('world.json');
      const http = await adminClient(baseUrl, world);
      checks.add('auth', 'second cutover: admin signs in with password and TOTP', 'pass');
      await checks.run('accounts', 'second cutover: the first account still syncs', async () => {
        await liveMessage(cfg, http, world, 'again');
        return true;
      });
      await checkAccounts(world, http, 'new-again');
      save('world.json', world);
      break;
    }
    default:
      throw new Error(`unknown phase ${phase ?? '(none)'}`);
  }
} catch (error) {
  fatal = error;
  checks.add('run', `${phase} stopped early`, 'fail', error instanceof Error ? error.message : String(error));
}
if (phase && phase !== 'snapshot') report(phase);
if (fatal) console.error(fatal);
process.exit(fatal || checks.failed.length ? 1 : 0);
