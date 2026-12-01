import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AssignSignatureBody,
  Signature,
  SignatureAssignment,
  SignatureImage,
  SignatureImageQuotaError,
  signaturesRoutes,
  UpdateSignatureBody,
} from './signatures.ts';

const specFile = readFileSync(new URL('../../../../specs/api/signatures.md', import.meta.url), 'utf8');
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

const SIG_ID = '1d4f9b2a-7c3e-4a68-b5d0-2e8f6a9c1b34';
const ACCOUNT_ID = '3f2b8c1e-5a47-4d3e-9b6a-1c2d3e4f5a6b';

describe('signatures contract', () => {
  it('has unique route ids', () => {
    const ids = signaturesRoutes.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points every route at an existing spec anchor', () => {
    for (const route of signaturesRoutes) {
      const [file, anchor] = route.spec.split('#');
      expect(file).toBe('specs/api/signatures.md');
      expect(anchors.has(anchor ?? ''), `${route.id} -> ${route.spec}`).toBe(true);
    }
  });

  it('accepts a library entry, including an empty one', () => {
    const entry = {
      id: SIG_ID,
      name: 'Ann (ann@example.org)',
      html: '<p>Ann<br>Example</p>',
      created_at: '2026-10-01T08:00:00.000Z',
      updated_at: '2026-10-01T08:00:00.000Z',
    };
    expect(Signature.parse(entry)).toBeTruthy();
    expect(Signature.parse({ ...entry, html: '' })).toBeTruthy();
  });

  it('validates the assignment body and answer', () => {
    expect(
      AssignSignatureBody.parse({ accountId: ACCOUNT_ID, aliasId: null, signatureId: SIG_ID }),
    ).toBeTruthy();
    expect(AssignSignatureBody.parse({ accountId: ACCOUNT_ID, signatureId: null })).toBeTruthy();
    expect(AssignSignatureBody.safeParse({ signatureId: SIG_ID }).success).toBe(false);
    expect(
      SignatureAssignment.parse({ accountId: ACCOUNT_ID, aliasId: null, signatureId: null, signature: null }),
    ).toBeTruthy();
    expect(UpdateSignatureBody.parse({ name: 'New name' })).toBeTruthy();
  });

  it('accepts an upload answer and the quota error', () => {
    expect(
      SignatureImage.parse({
        id: '7e6d5c4b-3a29-4180-9f0e-1d2c3b4a5968',
        url: '/api/signature-images/7e6d5c4b-3a29-4180-9f0e-1d2c3b4a5968',
        width: 600,
        height: 200,
      }),
    ).toBeTruthy();
    expect(
      SignatureImageQuotaError.parse({ error: 'You have reached the limit', code: 'signature_image_quota' }),
    ).toBeTruthy();
  });
});
