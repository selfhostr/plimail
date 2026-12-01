// `pnpm diff:render`: the render differential (#25, G2 #22). The same corpus goes to two lab mailboxes,
// one read by the old backend and one by the new; both are read through the API (list rows, message,
// body with images blocked then proxied) and compared field by field, paired by Message-ID.
// Report in RENDER_OUT (e2e/diff/out/render): render.md, and each side's raw answers as JSON.
// Exit 0 when every difference is explained (explained.ts), 1 when one is not, 2 when it could not run.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { explained, renderExplained } from '../explained.ts';
import { Api, fill, prepare, snapshot, waitForRows } from './render/collect.ts';
import { renderCorpus } from './render/corpus.ts';
import { diffSnapshots, renderReport } from './render/diff.ts';

const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

async function main(): Promise<number> {
  const e = process.env;
  const legacyUrl = e.RENDER_LEGACY_URL || e.LEGACY_BASE_URL || 'http://localhost:13000';
  const newUrl = e.RENDER_NEW_URL || e.NEW_BASE_URL;
  if (!newUrl) {
    console.error('Set RENDER_NEW_URL (the new backend). See e2e/README.md.');
    return 2;
  }
  const password = e.RENDER_MAIL_PASSWORD || 'test';
  const side = (prefix: string, user: string, host: string) => ({
    user: e[`RENDER_${prefix}_MAILBOX`] || user,
    password,
    host: e[`RENDER_${prefix}_MAIL_HOST`] || host,
    imapPort: Number(e[`RENDER_${prefix}_IMAP_PORT`] || 1143),
  });
  const oldBox = side('LEGACY', 'u6', 'host.docker.internal');
  const newBox = side('NEW', 'u7', '127.0.0.1');
  const address = (u: string) => `${u}@lab.test`;
  const admin = {
    user: e.RENDER_ADMIN_USER || 'render-admin',
    password: e.RENDER_ADMIN_PASSWORD || 'render-admin-password',
  };
  const out = resolve(root, e.RENDER_OUT || 'e2e/diff/out/render');
  const timeoutMs = Number(e.RENDER_SYNC_TIMEOUT_MS || 180_000);

  const corpus = await renderCorpus();
  const ids = corpus.map((m) => m.messageId);
  if (e.RENDER_SEED !== '0') {
    const imap = { host: e.RENDER_IMAP_HOST || '127.0.0.1', port: Number(e.RENDER_IMAP_PORT || 1143) };
    for (const box of [oldBox, newBox]) {
      console.error(`filling ${box.user} with ${corpus.length} messages`);
      await fill({ ...imap, user: box.user, password }, corpus);
    }
  }

  const run = async (url: string, box: typeof oldBox) => {
    const api = new Api(url);
    const accountId = await prepare(api, admin, { ...box, address: address(box.user) });
    const rows = await waitForRows(api, accountId, ids, timeoutMs);
    console.error(`${url}: ${rows.size} rows listed, reading bodies`);
    return snapshot(api, accountId, rows, ids);
  };
  const [legacy, neu] = await Promise.all([run(legacyUrl, oldBox), run(newUrl, newBox)]);

  mkdirSync(out, { recursive: true });
  const raw = (m: typeof legacy) =>
    JSON.stringify(Object.fromEntries(corpus.map((c) => [c.name, m.get(c.messageId)])), null, 1);
  writeFileSync(join(out, 'legacy.json'), raw(legacy));
  writeFileSync(join(out, 'new.json'), raw(neu));

  const result = diffSnapshots(corpus, legacy, neu, `${newBox.user}=${oldBox.user}`);
  const report = renderReport(
    corpus,
    result,
    [...renderExplained, ...explained],
    { legacy: legacyUrl, new: newUrl },
    renderExplained,
  );
  writeFileSync(join(out, 'render.md'), report.markdown);
  process.stdout.write(report.markdown);
  console.error(`report: ${join(out, 'render.md')}`);
  return report.unexplained > 0 || result.missing.length > 0 ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(`diff:render failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  },
);
