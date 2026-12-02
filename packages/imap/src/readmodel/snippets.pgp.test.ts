import { PGP_ENCRYPTED_SNIPPET } from '@plimail/mime';
import { describe, expect, it } from 'vitest';
import { fakeBodyClient } from '../body/fakeBodyClient.testkit.ts';
import type { StructNode } from '../body/structure.ts';
import { readSnippet } from './snippets.ts';

const ARMOR = '-----BEGIN PGP MESSAGE-----\n\nhF4DpxmJK1STyiUSAQdA\n-----END PGP MESSAGE-----\n';
const plain: StructNode = { part: '1', type: 'text/plain', size: 20, parameters: { charset: 'utf-8' } };

describe('readSnippet on OpenPGP mail', () => {
  it('lists PGP/MIME as the marker without downloading a byte', async () => {
    const structure: StructNode = {
      type: 'multipart/encrypted',
      parameters: { protocol: 'application/pgp-encrypted', boundary: 'b' },
      childNodes: [
        { part: '1', type: 'application/pgp-encrypted', size: 12 },
        { part: '2', type: 'application/octet-stream', size: 600 },
      ],
    };
    const { client, calls } = fakeBodyClient(structure, {
      '1': Buffer.from('Version: 1'),
      '2': Buffer.from(ARMOR),
    });
    expect(await readSnippet(client, 1, structure)).toBe(PGP_ENCRYPTED_SNIPPET);
    expect(calls.filter((c) => c.startsWith('download'))).toEqual([]);
  });

  it('lists an inline armored text as the marker, not as ciphertext', async () => {
    const { client } = fakeBodyClient(plain, { '1': Buffer.from(ARMOR) });
    expect(await readSnippet(client, 1, plain)).toBe(PGP_ENCRYPTED_SNIPPET);
  });

  it('leaves ordinary mail alone', async () => {
    const { client } = fakeBodyClient(plain, { '1': Buffer.from('see you at noon') });
    expect(await readSnippet(client, 1, plain)).toBe('see you at noon');
  });
});
