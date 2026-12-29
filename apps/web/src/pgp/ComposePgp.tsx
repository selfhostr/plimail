import { useQuery } from '@tanstack/react-query';
import type { PrivateKey } from 'openpgp';
import { type ReactNode, Suspense, useCallback, useMemo, useRef, useState } from 'react';
import type { Account } from '../app/api.ts';
import { lazy } from '../app/lazyFile.tsx';
import type { ComposeDraft, SendBody } from '../screens/compose/draft.ts';
import { senderOf } from '../screens/compose/draft.ts';
import type { KeyRequest } from './GenerateKeyDialog.tsx';
import { keyInfo, readArmoredKeys } from './openpgp.ts';
import { lookupKeys, type OwnKey, ownKeyFor, useOwnKeys } from './queries.ts';
import { PgpSendError, pgpSendBody, type RecipientKeys } from './send.ts';
import { pgp } from './strings.ts';
import { useUnlock } from './Unlock.tsx';

const GenerateKeyDialog = lazy(() => import('./GenerateKeyDialog.tsx'));

const t = pgp.compose;

type Status = 'ok' | 'missing' | 'invalid' | 'error';

/** Each address's usable keys, from the user's own keys and keyring, then its Web Key Directory. */
async function findKeys(emails: string[]): Promise<{ statuses: Map<string, Status>; keys: RecipientKeys }> {
  const results = await lookupKeys(emails, false);
  const statuses = new Map<string, Status>();
  const keys: RecipientKeys = new Map();
  for (const email of emails) {
    const r = results[email];
    if (!r) {
      statuses.set(email, 'error');
      continue;
    }
    if (r.keys.length === 0) {
      statuses.set(email, r.error ? 'error' : 'missing');
      continue;
    }
    const usable: string[] = [];
    for (const row of r.keys) {
      try {
        const [key] = await readArmoredKeys(row.armored);
        if (key && (await keyInfo(key)).canEncrypt) usable.push(row.armored);
      } catch {
        // a key that does not read encrypts nothing
      }
    }
    statuses.set(email, usable.length ? 'ok' : 'invalid');
    if (usable.length) keys.set(email, usable);
  }
  return { statuses, keys };
}

/** The address the message goes out from: the alias's, or the account's. */
function identity(
  accounts: readonly Account[] | undefined,
  from: string,
): { email: string; name: string } | null {
  const { accountId, aliasId } = senderOf(from);
  const account = accounts?.find((a) => a.id === accountId);
  if (!account) return null;
  const alias = aliasId ? account.aliases.find((al) => al.id === aliasId) : null;
  return alias
    ? { email: alias.email, name: alias.name || account.sender_name || account.name }
    : { email: account.email_address, name: account.sender_name || account.name };
}

export type PgpCompose = {
  /** The unlock prompt and the key prompt: render it once. */
  dialog: ReactNode;
  /** The message goes out signed (Options > Signer avec PGP). */
  sign: boolean;
  /** The key a draft to be encrypted is kept under: the sender's, else any of the user's. Null: it is not kept. */
  draftKey: OwnKey | null;
  /** Why "Envoyer chiffré" cannot be chosen now, or null. */
  cannotEncrypt: string | null;
  /** Why the message cannot go as chosen, or null. */
  problemFor: (encrypt: boolean) => string | null;
  /** The body of `mailSend.send` for the message as chosen; makes the key, and unlocks it, first if it has to. */
  build: (d: ComposeDraft, undoSeconds: number, encrypt: boolean) => Promise<SendBody>;
};

/**
 * Signer (an option of the message) and Envoyer chiffré (an action of the send button) in Écrire. Encrypting is
 * offered once a public key is known for every recipient (the user's own keys and keyring first, then the
 * recipient's Web Key Directory). The sender needs no key of their own beforehand: the first signature or
 * encryption makes one for the address (one prompt, for the account password), so the Sent copy stays readable.
 * A choice never silently falls back to a message in the clear: if a key is missing when the message is about
 * to go, it does not go.
 */
export function usePgpCompose(o: {
  draft: ComposeDraft;
  accounts: readonly Account[] | undefined;
  signatureHtml: string | null;
}): PgpCompose {
  const { draft, accounts, signatureHtml } = o;
  const sign = !!draft.sign;
  const own = useOwnKeys();
  const { unlock, dialog: unlockDialog } = useUnlock();
  const me = identity(accounts, draft.from);
  const ownKey: OwnKey | null = useMemo(() => (me ? ownKeyFor(own.data, me.email) : null), [own.data, me]);

  const draftKey = ownKey ?? own.data?.find((k) => !k.stale) ?? null;

  // The key prompt: opened by `ensureKey`, settled by the dialog.
  const [asking, setAsking] = useState<KeyRequest | null>(null);
  const settle = useRef<{ ok: (k: OwnKey) => void; no: (e: Error) => void } | null>(null);
  const ensureKey = useCallback(
    (request: KeyRequest) =>
      new Promise<OwnKey>((ok, no) => {
        settle.current = { ok, no };
        setAsking(request);
      }),
    [],
  );

  const recipients = useMemo(
    () => [...new Set([...draft.to, ...draft.cc, ...draft.bcc].map((r) => r.email.toLowerCase()))].sort(),
    [draft.to, draft.cc, draft.bcc],
  );
  const lookup = useQuery({
    queryKey: ['pgp.lookup', 'compose', recipients],
    queryFn: () => findKeys(recipients),
    enabled: recipients.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const missing = useMemo(
    () => recipients.filter((e) => lookup.data?.statuses.get(e) !== 'ok'),
    [recipients, lookup.data],
  );

  /** Why encrypting is not on offer, or null. */
  const cannotEncrypt: string | null =
    recipients.length === 0
      ? t.encryptNeedsRecipients
      : lookup.isPending
        ? t.checking
        : lookup.isError
          ? t.lookupFailed
          : missing.length
            ? t.needKeys(missing)
            : null;

  const problemFor = (encrypt: boolean) => (encrypt ? cannotEncrypt : null);

  const build = useCallback(
    async (d: ComposeDraft, undoSeconds: number, encrypt: boolean): Promise<SendBody> => {
      if (!me) throw new PgpSendError('noOwnKey');
      let key = ownKey;
      if (!key) {
        const sender = senderOf(d.from);
        try {
          key = await ensureKey({ email: me.email, name: me.name, accountId: sender.accountId || null });
        } catch {
          throw new Error(pgp.autoKey.cancelled);
        }
      }
      let signingKey: PrivateKey | null = null;
      if (sign) {
        try {
          signingKey = await unlock(key);
        } catch {
          throw new Error(t.unlock);
        }
      }
      return pgpSendBody(d, undoSeconds, {
        sign,
        encrypt,
        fromName: me.name,
        fromEmail: me.email,
        signatureHtml,
        ownPublic: key.armoredPublic,
        signingKey,
        recipientKeys: lookup.data?.keys ?? new Map(),
      });
    },
    [me, ownKey, sign, unlock, ensureKey, signatureHtml, lookup.data],
  );

  const dialog = (
    <>
      {unlockDialog}
      {asking ? (
        <Suspense fallback={null}>
          <GenerateKeyDialog
            request={asking}
            onDone={(key) => {
              settle.current?.ok(key);
              setAsking(null);
            }}
            onCancel={() => {
              settle.current?.no(new Error('cancelled'));
              setAsking(null);
            }}
          />
        </Suspense>
      ) : null}
    </>
  );

  return { dialog, sign, draftKey, cannotEncrypt, problemFor, build };
}
