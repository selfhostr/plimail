import { useQuery } from '@tanstack/react-query';
import type { PrivateKey } from 'openpgp';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { ToggleButton } from 'react-aria-components';
import type { Account } from '../app/api.ts';
import type { ComposeDraft, SendBody } from '../screens/compose/draft.ts';
import { senderOf } from '../screens/compose/draft.ts';
import { IconLock, IconSignature } from '../screens/mail/safety/icons.tsx';
import { InfoTip } from '../settings/kit/InfoTip.tsx';
import s from './ComposePgp.module.css';
import { keyInfo, readArmoredKeys } from './openpgp.ts';
import { lookupKeys, type OwnKey, ownKeyFor, useOwnKeys } from './queries.ts';
import { PgpSendError, pgpSendBody, type RecipientKeys } from './send.ts';
import { pgp } from './strings.ts';
import { useUnlock } from './Unlock.tsx';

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
  /** Signer and Chiffrer, for the composer's bottom bar. */
  buttons: ReactNode;
  /** The unlock prompt: render it once. */
  dialog: ReactNode;
  sign: boolean;
  encrypt: boolean;
  /** Why the message cannot go as chosen, or null. */
  problem: string | null;
  /** The body of `mailSend.send` for the message as chosen; unlocks the key first if it has to. */
  build: (d: ComposeDraft, undoSeconds: number) => Promise<SendBody>;
};

/**
 * Signer and Chiffrer in Écrire. Chiffrer is offered once a public key is known for every recipient (the user's own
 * keys and keyring first, then the recipient's Web Key Directory) and the sender has a key of their own, so the
 * Sent copy stays readable. A choice never silently falls back to a message in the clear: if a key is missing when
 * the message is about to go, it does not go.
 */
export function usePgpCompose(o: {
  draft: ComposeDraft;
  accounts: readonly Account[] | undefined;
  signatureHtml: string | null;
}): PgpCompose {
  const { draft, accounts, signatureHtml } = o;
  const [sign, setSign] = useState(false);
  const [encrypt, setEncrypt] = useState(false);
  const own = useOwnKeys();
  const { unlock, dialog } = useUnlock();
  const me = identity(accounts, draft.from);
  const ownKey: OwnKey | null = useMemo(() => (me ? ownKeyFor(own.data, me.email) : null), [own.data, me]);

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

  /** Why Chiffrer is not on offer, or null. */
  const cannotEncrypt: string | null = !ownKey
    ? t.noOwnKey
    : recipients.length === 0
      ? null
      : lookup.isPending
        ? t.checking
        : lookup.isError
          ? t.lookupFailed
          : missing.length
            ? t.needKeys(missing)
            : null;
  const canEncrypt = !!ownKey && recipients.length > 0 && !cannotEncrypt;

  const problem =
    (encrypt && cannotEncrypt) ||
    (encrypt && recipients.length === 0 ? t.needKeys([]) : null) ||
    (sign && !ownKey ? t.noOwnKey : null);

  const build = useCallback(
    async (d: ComposeDraft, undoSeconds: number): Promise<SendBody> => {
      if (!me || !ownKey) throw new PgpSendError('noOwnKey');
      let signingKey: PrivateKey | null = null;
      if (sign) {
        try {
          signingKey = await unlock(ownKey);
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
        ownPublic: ownKey.armoredPublic,
        signingKey,
        recipientKeys: lookup.data?.keys ?? new Map(),
      });
    },
    [me, ownKey, sign, encrypt, unlock, signatureHtml, lookup.data],
  );

  const reasonSign = ownKey ? null : t.noOwnKey;
  const buttons = (
    <span className={s.bar}>
      <ToggleButton
        className={s.toggle}
        isSelected={sign}
        onChange={setSign}
        isDisabled={!ownKey && !sign}
        aria-label={t.signTitle}
      >
        <IconSignature />
        {t.sign}
      </ToggleButton>
      <ToggleButton
        className={s.toggle}
        isSelected={encrypt}
        onChange={setEncrypt}
        isDisabled={!canEncrypt && !encrypt}
        aria-label={t.encryptTitle}
      >
        <IconLock />
        {t.encrypt}
      </ToggleButton>
      <InfoTip>
        {encrypt && cannotEncrypt ? cannotEncrypt : (cannotEncrypt ?? reasonSign ?? pgp.compose.info)}
      </InfoTip>
    </span>
  );

  return { buttons, dialog, sign, encrypt, problem, build };
}
