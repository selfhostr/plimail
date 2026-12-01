// Runs the corpus through the OLD backend, as a black box, and prints what it made of each message as JSON.
//
//   node oldReference.mjs <old backend dir> <corpus dir>
//
// The old backend reads mail only through IMAP (BODYSTRUCTURE, ENVELOPE, part fetches), so each .eml is
// APPENDed to a throwaway folder on the lab Dovecot (LAB_IMAP_HOST/PORT/USER/PASS, default 127.0.0.1:1143
// u5/test) and then read back by the old code itself:
// - headers: the sync fetch its folder sync runs, handed to messageParser.parseMessage;
// - body: ImapManager#fetchMessageBody (structure walk, part decoding, inline images, calendar card),
//   then emailSanitizer.sanitizeEmail and messageParser.snippetFromBody, as its body store does.
// Only the edges that would boot the whole app are replaced: src/index.js (the app entry point, which
// connects to Redis and migrates the database at import) and db.js's query (it answers the connection
// policy query with "private hosts and plain IMAP allowed", for the lab, and nothing else).
// The old backend needs its own node_modules (npm ci in that directory).
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [oldArg, corpusArg] = process.argv.slice(2);
if (!oldArg || !corpusArg) {
  console.error('usage: node oldReference.mjs <old backend dir> <corpus dir>');
  process.exit(2);
}
const OLD = resolve(oldArg);
const CORPUS = resolve(corpusArg);
const url = (rel) => pathToFileURL(join(OLD, rel)).href;

const INDEX = url('src/index.js');
const DB = url('src/services/db.js');
registerHooks({
  load(u, context, next) {
    if (u === INDEX) {
      return {
        format: 'module',
        shortCircuit: true,
        source:
          'export const imapManager = null; export const APP_VERSION = "0"; export function restartAfterRestore() {}',
      };
    }
    if (u === DB) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export * from ${JSON.stringify(`${DB}?real`)};
export async function query(text) {
  if (/system_settings/.test(text)) {
    return { rows: ['allow_private_hosts', 'allow_insecure_tls', 'allow_nonstandard_ports'].map((key) => ({ key, value: 'true' })) };
  }
  return { rows: [], rowCount: 0 };
}`,
      };
    }
    return next(u, context);
  },
});

// Logs of the old code go to stderr: stdout carries the JSON only.
console.log =
  console.info =
  console.warn =
  console.debug =
    (...a) => process.stderr.write(`${a.join(' ')}\n`);

const { ImapFlow } = createRequire(join(OLD, 'package.json'))('imapflow');
const parser = await import(url('src/services/messageParser.js'));
const sanitizer = await import(url('src/services/emailSanitizer.js'));
const engine = await import(url('src/services/imapManager.js'));

const lab = {
  host: process.env.LAB_IMAP_HOST ?? '127.0.0.1',
  port: Number(process.env.LAB_IMAP_PORT ?? 1143),
  user: process.env.LAB_IMAP_USER ?? 'u5',
  pass: process.env.LAB_IMAP_PASS ?? 'test',
};
const account = {
  id: `mime-diff-${process.pid}`,
  email_address: `${lab.user}@lab.test`,
  imap_host: lab.host,
  imap_port: lab.port,
  imap_tls: false,
  imap_skip_tls_verify: false,
  auth_user: lab.user,
  auth_pass: lab.pass,
};
// The part numbers the old sync asks for alongside the structure, for its preview line.
const SYNC_PREFETCH_PARTS = ['1', '1.1', '1.2', '2', '2.1', '2.2', '1.1.1', '1.2.1'];

const iso = (d) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null);
const addrs = (list) => (list ?? []).map((a) => ({ name: a.name ?? '', email: a.email ?? '' }));

const client = new ImapFlow({
  host: lab.host,
  port: lab.port,
  secure: false,
  auth: { user: lab.user, pass: lab.pass },
  logger: false,
});
await client.connect();
const folder = `mime-diff-${process.pid}-${Date.now()}`;
await client.mailboxCreate(folder);
const out = {};
try {
  const files = readdirSync(CORPUS)
    .filter((f) => f.endsWith('.eml'))
    .sort();
  const uids = new Map();
  for (const file of files) {
    const res = await client.append(folder, readFileSync(join(CORPUS, file)));
    if (!res?.uid) throw new Error(`APPEND of ${file} returned no UID`);
    uids.set(file, res.uid);
  }
  for (const file of files) {
    const uid = uids.get(file);
    const entry = {};
    try {
      const lock = await client.getMailboxLock(folder);
      let msg;
      try {
        msg = await client.fetchOne(
          String(uid),
          {
            uid: true,
            flags: true,
            envelope: true,
            bodyStructure: true,
            size: true,
            internalDate: true,
            headers: true,
            bodyParts: SYNC_PREFETCH_PARTS,
          },
          { uid: true },
        );
      } finally {
        lock.release();
      }
      const meta = await parser.parseMessage(msg);
      Object.assign(entry, {
        subject: meta.subject,
        from: meta.fromEmail || meta.fromName ? [{ name: meta.fromName, email: meta.fromEmail }] : [],
        to: addrs(meta.to),
        cc: addrs(meta.cc),
        date: iso(msg.envelope?.date),
        syncSnippet: meta.snippet,
        hasAttachments: meta.hasAttachments,
      });
      const body = await engine.ImapManager.prototype.fetchMessageBody.call(
        { _secondaryConnectBlocked: () => null },
        account,
        uid,
        folder,
      );
      const sanitized = body.html ? sanitizer.sanitizeEmail(body.html) : null;
      Object.assign(entry, {
        text: body.text,
        html: body.html,
        sanitized,
        snippet: parser.snippetFromBody(body.text, sanitized || body.html),
        attachments: (body.attachments ?? []).map((a) => ({
          part: a.part,
          filename: a.filename ?? null,
          type: a.type ?? null,
          size: a.size ?? null,
          disposition: a.disposition || null,
        })),
        inlineParts: body.inlineParts ?? [],
      });
    } catch (err) {
      entry.error = String(err?.stack ?? err);
    }
    out[file] = entry;
  }
} finally {
  try {
    await client.mailboxDelete(folder);
  } catch {
    // the lab is thrown away anyway
  }
  await client.logout().catch(() => {});
  engine.evictPool(account.id);
}
process.stdout.write(JSON.stringify(out), () => process.exit(0));
