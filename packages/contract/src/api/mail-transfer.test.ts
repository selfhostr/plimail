import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MailTransferImportBody, MailTransferImportResult, mailTransferRoutes } from './mail-transfer.ts';
import { v11EmptyRoutes } from './v1-1-empty.ts';

const specFile = readFileSync(new URL('../../../../specs/api/mail-transfer.md', import.meta.url), 'utf8');
const anchors = new Set(
  specFile
    .split('\n')
    .filter((l) => l.startsWith('## '))
    .map((l) =>
      l
        .slice(3)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replace(/ /g, '-'),
    ),
);

const ACCOUNT = '6f1c2f7e-3a7b-4a39-9a43-0d3c1c1f9b11';

describe('mail-transfer contract', () => {
  it('has unique route ids pointing at existing spec anchors', () => {
    const ids = mailTransferRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const route of mailTransferRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/mail-transfer.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('defines POST /api/mail-transfer/import once, with the batch body the web sends', () => {
    const all = [...mailTransferRoutes, ...v11EmptyRoutes].filter(
      (r) => r.method === 'POST' && r.path === '/api/mail-transfer/import',
    );
    expect(all.map((r) => r.id)).toEqual(['mailTransfer.import']);
    const batch = { accountId: ACCOUNT, folder: 'INBOX', messages: [{ raw: 'U3ViamVjdDogeA0KDQp5' }] };
    expect(MailTransferImportBody.safeParse(batch).success).toBe(true);
    expect(MailTransferImportBody.safeParse({ ...batch, messages: [] }).success).toBe(false);
    const many = Array.from({ length: 51 }, () => ({ raw: 'eA==' }));
    expect(MailTransferImportBody.safeParse({ ...batch, messages: many }).success).toBe(false);
  });

  it('accepts the outcomes the web reads', () => {
    expect(
      MailTransferImportResult.safeParse({
        results: [
          { index: 0, status: 'imported' },
          { index: 1, status: 'skipped' },
          { index: 2, status: 'failed', error: 'Not a mail message', code: 'invalid' },
        ],
      }).success,
    ).toBe(true);
  });
});
