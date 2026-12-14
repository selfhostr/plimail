import { route } from '@plimail/client';
import type { AccountWithAliases, Signature } from '@plimail/contract';
import { HttpResponse, type RequestHandler } from 'msw';
import type { z } from 'zod';
import * as fx from '../fixtures.ts';
import { body, fail, mockRoute } from './route.ts';

type Sig = z.input<typeof Signature>;
type Acc = z.input<typeof AccountWithAliases>;

const T = '2026-11-01T09:00:00.000Z';
const WORK = fx.id(7001);
const PERSO = fx.id(7002);
const ALIAS = fx.id(7100);

function initialSignatures(): Sig[] {
  return [
    {
      id: PERSO,
      name: 'Perso',
      html: '<p>Noé</p><p>À bientôt</p>',
      created_at: T,
      updated_at: T,
    },
    {
      id: WORK,
      name: 'Travail',
      html: '<p><strong>Noé Martin</strong></p><p>selfhostr</p>',
      created_at: T,
      updated_at: T,
    },
  ];
}

function initialAccounts(): Acc[] {
  const base = fx.accounts.map((a) => ({ ...a, aliases: [...a.aliases] }));
  const first = base[0];
  if (first) {
    first.signature_id = PERSO;
    first.signature = '<p>Noé</p><p>À bientôt</p>';
    first.signature_enabled = true;
    first.aliases = [
      {
        id: ALIAS,
        account_id: first.id,
        name: 'Noé (asso)',
        email: 'noe@asso.test',
        reply_to: null,
        signature: null,
        signature_id: null,
        created_at: T,
      },
    ];
  }
  return base;
}

// A 4x4 red PNG.
const LOGO_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR4nGP8z8DwnwEJMGIXAAA+pAIB5F0wGwAAAABJRU5ErkJggg==';
const LOGO_HTML = `<p>Noé <img src="${LOGO_PNG}" alt="logo" width="40"></p>`;

let signatures = initialSignatures();
let accounts = initialAccounts();
let nextId = 7500;
let nextImageId = 7800;
const images = new Map<string, { type: string; data: ArrayBuffer }>();

/** The mock accounts of this section: three accounts, the first with one identity. */
export function signatureAccounts() {
  return accounts;
}

function copyOf(signatureId: string | null | undefined): string | null {
  return signatures.find((x) => x.id === signatureId)?.html || null;
}

/** The accounts routes are answered here too: they hold the signature columns this section changes. */
export const signatureAccountHandlers: RequestHandler[] = [
  mockRoute(route('accounts.list'), () => accounts),
  mockRoute(route('accounts.update'), async ({ params, request }) => {
    const patch = await body<{ signature_enabled?: boolean }>(request);
    const acc = accounts.find((a) => a.id === params.id);
    if (!acc) return fail(404, 'Account not found');
    if (patch.signature_enabled !== undefined) acc.signature_enabled = patch.signature_enabled;
    return { ...acc, aliases: undefined };
  }),
];

export const signaturesHandlers: RequestHandler[] = [
  ...signatureAccountHandlers,
  // The browser tests set `__mockSignatureImage` to get a signature whose logo is a data: image, as an import leaves it.
  mockRoute(route('signatures.list'), () =>
    (globalThis as { __mockSignatureImage?: boolean }).__mockSignatureImage
      ? [...signatures, { ...signatures[0], id: fx.id(7900), name: 'Avec logo', html: LOGO_HTML } as Sig]
      : signatures,
  ),
  mockRoute(route('signatures.create'), async ({ request }) => {
    const b = await body<{ name: string; html?: string | null }>(request);
    if (!b.name?.trim()) return fail(400, 'A signature needs a name');
    if (signatures.length >= 100) return fail(409, 'You can keep at most 100 signatures');
    const sig = {
      id: fx.id(++nextId),
      name: b.name.trim(),
      html: b.html ?? '',
      created_at: T,
      updated_at: T,
    };
    signatures.push(sig);
    return HttpResponse.json(sig, { status: 201 });
  }),
  mockRoute(route('signatures.assign'), async ({ request }) => {
    const b = await body<{ accountId: string; aliasId?: string | null; signatureId?: string | null }>(
      request,
    );
    const acc = accounts.find((a) => a.id === b.accountId);
    if (!acc) return fail(404, 'Account not found');
    if (b.signatureId && !signatures.some((x) => x.id === b.signatureId)) {
      return fail(404, 'Signature not found');
    }
    const signature = copyOf(b.signatureId);
    if (b.aliasId) {
      const alias = acc.aliases.find((x) => x.id === b.aliasId);
      if (!alias) return fail(404, 'Alias not found');
      alias.signature_id = b.signatureId ?? null;
      alias.signature = signature;
    } else {
      acc.signature_id = b.signatureId ?? null;
      acc.signature = signature;
    }
    return {
      accountId: b.accountId,
      aliasId: b.aliasId ?? null,
      signatureId: b.signatureId ?? null,
      signature,
    };
  }),
  mockRoute(route('signatures.update'), async ({ params, request }) => {
    const b = await body<{ name?: string; html?: string | null }>(request);
    const sig = signatures.find((x) => x.id === params.id);
    if (!sig) return fail(404, 'Signature not found');
    if (b.name === undefined && b.html === undefined) return fail(400, 'Nothing to update');
    if (b.name !== undefined) {
      if (!b.name.trim()) return fail(400, 'A signature needs a name');
      sig.name = b.name.trim();
    }
    if (b.html !== undefined) {
      sig.html = b.html ?? '';
      for (const a of accounts) {
        if (a.signature_id === sig.id) a.signature = sig.html || null;
        for (const al of a.aliases) if (al.signature_id === sig.id) al.signature = sig.html || null;
      }
    }
    sig.updated_at = new Date().toISOString();
    return sig;
  }),
  // Signature images: the bytes are kept as sent and served back as they are.
  mockRoute(route('mailSend.uploadSignatureImage'), async ({ request }) => {
    const type = request.headers.get('content-type') ?? '';
    if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) return fail(415, 'Use a PNG, JPEG, GIF or WebP image');
    const id = fx.id(nextImageId++);
    images.set(id, { type, data: await request.arrayBuffer() });
    return HttpResponse.json(
      { id, url: `/api/signature-images/${id}`, width: 640, height: 160 },
      { status: 201 },
    );
  }),
  mockRoute(route('mailSend.getSignatureImage'), ({ params }) => {
    const img = images.get(String(params.id));
    if (!img) return new HttpResponse(null, { status: 404 });
    return new HttpResponse(img.data, { headers: { 'Content-Type': img.type } });
  }),
  mockRoute(route('signatures.delete'), ({ params }) => {
    if (!signatures.some((x) => x.id === params.id)) return fail(404, 'Signature not found');
    signatures = signatures.filter((x) => x.id !== params.id);
    for (const a of accounts) {
      if (a.signature_id === params.id) Object.assign(a, { signature_id: null, signature: null });
      for (const al of a.aliases) {
        if (al.signature_id === params.id) Object.assign(al, { signature_id: null, signature: null });
      }
    }
    return { ok: true };
  }),
];

/** Puts the mock state back as it was (between tests). */
export function resetSignaturesMocks() {
  signatures = initialSignatures();
  accounts = initialAccounts();
  nextId = 7500;
  nextImageId = 7800;
  images.clear();
}

export { ALIAS as signatureAliasId, PERSO as signaturePersoId, WORK as signatureWorkId };
