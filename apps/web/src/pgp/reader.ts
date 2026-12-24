// Reading an OpenPGP message in the browser: what is in the raw source, which of the user's keys opens it, the
// decrypted content and what its signature says. The plaintext lives in this component's state and nowhere else:
// it is not put in a query cache, a store or anything the app keeps, and it is never sent back to the server.
import { buildPath, route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Analyzed, Opened } from './mime.ts';
import {
  decryptArmored,
  encryptionKeyIds,
  keyMatches,
  PgpError,
  readArmoredKeys,
  type Signature,
  verifyCleartext,
  verifyDetached,
  WILDCARD_KEY_ID,
} from './openpgp.ts';
import { lookupKeys, type OwnKey, useOwnKeys } from './queries.ts';
import { isUnlocked } from './session.ts';
import { useUnlock } from './Unlock.tsx';

export type Verdict = 'verified' | 'good' | 'bad' | 'unknown' | 'partial' | 'none';
type SenderKey = { fingerprint: string; armored: string; verified: boolean };

/** The signature result with the trust the user gave the key: `verified` when it is good and they verified it. */
export function verdictOf(signature: Signature, senderKeys: readonly SenderKey[]): Verdict {
  if (signature.state === 'bad') return 'bad';
  if (signature.state === 'unknownKey') return 'unknown';
  if (signature.state !== 'good') return 'none';
  const row = senderKeys.find((k) => k.fingerprint.toLowerCase() === signature.fingerprint?.toLowerCase());
  return row?.verified ? 'verified' : 'good';
}

/** `text`: what a good inline signature covers, shown in place of the body. */
type Checked = { verdict: Verdict; text: string | null };

export async function verifySigned(analyzed: Analyzed, senderKeys: readonly SenderKey[]): Promise<Checked> {
  const armored = senderKeys.map((k) => k.armored);
  if (analyzed.kind === 'partlySigned') return { verdict: 'partial', text: null };
  if (analyzed.kind === 'signed') {
    const signature = await verifyDetached(analyzed.signedBytes, analyzed.signature, armored);
    return { verdict: verdictOf(signature, senderKeys), text: null };
  }
  if (analyzed.kind === 'inlineSigned') {
    const { text, signature } = await verifyCleartext(analyzed.cleartext, armored);
    // The body as the server gives it is the whole block, with what anyone can write in its armor (a `Comment:`, lines
    // around a second BEGIN or before END): under a good signature only what OpenPGP.js read as signed is shown.
    return { verdict: verdictOf(signature, senderKeys), text: signature.state === 'good' ? text : null };
  }
  return { verdict: 'none', text: null };
}

/** The user's keys that may open the message, best first: the ones it names, else (hidden recipients) all of them. */
async function findDecryptionKeys(
  armored: string,
  ownKeys: readonly OwnKey[],
  preferEmails: readonly string[],
): Promise<OwnKey[]> {
  const ids = await encryptionKeyIds(armored);
  const named: OwnKey[] = [];
  for (const row of ownKeys) {
    try {
      const [key] = await readArmoredKeys(row.armoredPublic);
      if (key && keyMatches(key, ids)) named.push(row);
    } catch {
      // a key that does not read opens nothing
    }
  }
  if (named.length || !ids.includes(WILDCARD_KEY_ID)) return named;
  const prefer = new Set(preferEmails);
  const score = (row: OwnKey) => (row.emails.some((e) => prefer.has(e)) ? 1 : 0);
  return [...ownKeys].sort((a, b) => score(b) - score(a));
}

export type Plain = { opened: Opened; verdict: Verdict; signer: string | null };

export type EncryptedPhase = 'checking' | 'locked' | 'decrypting' | 'noKey' | 'failed' | 'ready';

export type PgpReading =
  | { kind: 'none' }
  | {
      kind: 'signed';
      verdict: Verdict | 'checking';
      signer: string | null;
      /** Shown in place of the body: the signed text alone, for a good inline signature. */
      text: string | null;
    }
  | {
      kind: 'encrypted';
      phase: EncryptedPhase;
      plain: Plain | null;
      /** Asks for the passphrase if needed, then decrypts. */
      decrypt: () => void;
      /** The unlock prompt: render it once, anywhere. */
      dialog: ReactNode;
    };

/** The parser is loaded when the first PGP message is read: the mail screen does not need it before. */
const mime = () => import('./mime.ts');

async function fetchRaw(id: string, signal: AbortSignal): Promise<Uint8Array> {
  const res = await fetch(buildPath(route('mail.getRawMessage').path, { id }), {
    credentials: 'same-origin',
    signal,
  });
  if (!res.ok) throw new Error(String(res.status));
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * What the reader shows for a message the server recognized as OpenPGP (`pgp` of its body). `from` is the sender's
 * address: its key is looked up in the user's own keys and keyring only, never in a directory, since asking the
 * sender's domain for their key when a message is opened would tell them it was read.
 */
export function usePgpReading(
  id: string,
  kind: 'encrypted' | 'signed' | null,
  from: string | null,
): PgpReading {
  const enabled = kind !== null;
  const own = useOwnKeys(enabled);
  const { unlock, dialog } = useUnlock();
  const raw = useQuery({
    queryKey: ['pgp.raw', id],
    queryFn: ({ signal }) => fetchRaw(id, signal),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 60_000,
  });
  const analyzed = useQuery({
    queryKey: ['pgp.analyze', id],
    queryFn: async () => (await mime()).analyzeRaw(raw.data as Uint8Array),
    enabled: enabled && !!raw.data,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 60_000,
  });
  const sender = useQuery({
    queryKey: ['pgp.lookup', 'local', from],
    queryFn: async () => {
      const email = (from ?? '').toLowerCase();
      const found = await lookupKeys([email], true);
      return found[email]?.keys ?? [];
    },
    enabled: enabled && !!from,
    staleTime: 60_000,
  });
  const senderKeys: SenderKey[] = useMemo(() => sender.data ?? [], [sender.data]);
  const senderSettled = !from || !sender.isPending;

  const verdict = useQuery({
    queryKey: ['pgp.verify', id, senderKeys.map((k) => `${k.fingerprint}${k.verified ? '+' : ''}`)],
    queryFn: () => verifySigned(analyzed.data as Analyzed, senderKeys),
    enabled:
      enabled &&
      !!analyzed.data &&
      senderSettled &&
      analyzed.data.kind !== 'encrypted' &&
      analyzed.data.kind !== 'inlineEncrypted',
    gcTime: 0,
  });

  const encrypted =
    analyzed.data?.kind === 'encrypted' || analyzed.data?.kind === 'inlineEncrypted' ? analyzed.data : null;
  const candidates = useQuery({
    queryKey: ['pgp.candidates', id, (own.data ?? []).map((k) => k.fingerprint)],
    queryFn: async () =>
      findDecryptionKeys(
        encrypted?.armored ?? '',
        own.data ?? [],
        raw.data ? (await mime()).deliveryAddresses(raw.data) : [],
      ),
    enabled: !!encrypted && own.isSuccess && !!raw.data,
    gcTime: 0,
  });

  const [plain, setPlain] = useState<Plain | null>(null);
  const [phase, setPhase] = useState<EncryptedPhase>('checking');
  const running = useRef(false);
  // A new message starts from nothing: the plaintext of the last one does not outlive it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `id` is what resets it
  useEffect(() => {
    setPlain(null);
    setPhase('checking');
    running.current = false;
  }, [id]);

  const attempt = useCallback(
    async (rows: OwnKey[], interactive: boolean) => {
      if (!encrypted || running.current) return;
      running.current = true;
      setPhase('decrypting');
      try {
        for (const row of rows) {
          let key: Awaited<ReturnType<typeof unlock>>;
          try {
            if (!interactive && !isUnlocked(row.fingerprint)) continue;
            key = await unlock(row);
          } catch {
            // the prompt was closed
            setPhase('locked');
            return;
          }
          try {
            const { data, signature } = await decryptArmored(encrypted.armored, {
              decryptionKey: key,
              verificationArmored: senderKeys.map((k) => k.armored),
            });
            const opened = await (await mime()).openPlaintext(data);
            let sig = verdictOf(signature, senderKeys);
            // Signed, then encrypted: the signature is inside, over the entity.
            if (sig === 'none' && opened.signed) {
              sig = verdictOf(
                await verifyDetached(
                  opened.signed.signedBytes,
                  opened.signed.signature,
                  senderKeys.map((k) => k.armored),
                ),
                senderKeys,
              );
            }
            if (sig === 'none' && opened.partlySigned) sig = 'partial';
            setPlain({ opened, verdict: sig, signer: from });
            setPhase('ready');
            return;
          } catch (err) {
            // a hidden recipient: the next key may be the one
            if (!(err instanceof PgpError)) throw err;
          }
        }
        setPhase(interactive ? 'failed' : 'locked');
      } catch {
        setPhase('failed');
      } finally {
        running.current = false;
      }
    },
    [encrypted, unlock, senderKeys, from],
  );

  // A key this tab has already unlocked reads it without asking.
  const rows = candidates.data;
  useEffect(() => {
    if (!encrypted || !rows || !senderSettled || plain || running.current) return;
    if (rows.length === 0) {
      setPhase('noKey');
      return;
    }
    if (rows.some((r) => isUnlocked(r.fingerprint))) void attempt(rows, false);
    else setPhase('locked');
  }, [encrypted, rows, senderSettled, plain, attempt]);

  if (!enabled) return { kind: 'none' };
  if (encrypted) {
    return {
      kind: 'encrypted',
      phase: plain ? 'ready' : phase,
      plain,
      decrypt: () => void attempt(rows ?? [], true),
      dialog,
    };
  }
  if (analyzed.data) {
    if (verdict.data !== undefined) return { kind: 'signed', ...verdict.data, signer: from };
    if (verdict.isError) return { kind: 'signed', verdict: 'none', signer: from, text: null };
    return { kind: 'signed', verdict: 'checking', signer: from, text: null };
  }
  if (analyzed.isError || raw.isError) return { kind: 'none' };
  return { kind: 'signed', verdict: 'checking', signer: from, text: null };
}
