// The user's OpenPGP keys and keyring, and the lookup of the key to write to an address.
import { type CallResult, type RouteById, route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../app/api.ts';

export type OwnKey = CallResult<RouteById<'pgp.listKeys'>>['keys'][number];
export type RingKey = CallResult<RouteById<'pgp.listKeyring'>>['keys'][number];
export type LookupEntry = CallResult<RouteById<'pgp.lookup'>>['results'][string];

export const OWN_KEYS = ['pgp.listKeys'] as const;
export const RING_KEYS = ['pgp.listKeyring'] as const;

/** `enabled` false: the keys are not asked for (a message that is not OpenPGP does not need them). */
export function useOwnKeys(enabled = true) {
  return useQuery({
    queryKey: OWN_KEYS,
    queryFn: ({ signal }) => api.call(route('pgp.listKeys'), {}, { signal }),
    select: (r) => r.keys,
    enabled,
  });
}

export function useKeyring() {
  return useQuery({
    queryKey: RING_KEYS,
    queryFn: ({ signal }) => api.call(route('pgp.listKeyring'), {}, { signal }),
    select: (r) => r.keys,
  });
}

/** What a failed call says: the refusal's `code` (the server's reason), else null. */
export function codeOf(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : null;
}

export function useKeyMutations() {
  const qc = useQueryClient();
  const refreshOwn = () => qc.invalidateQueries({ queryKey: OWN_KEYS });
  const refreshRing = () => qc.invalidateQueries({ queryKey: RING_KEYS });
  return {
    addKey: useMutation({
      mutationFn: (body: {
        armoredPrivate: string;
        accountId: string | null;
        protection?: 'passphrase' | 'login';
        auto?: boolean;
      }) => api.call(route('pgp.addKey'), { body }),
      onSuccess: refreshOwn,
    }),
    linkKey: useMutation({
      mutationFn: (v: { id: string; accountId: string | null }) =>
        api.call(route('pgp.patchKey'), { params: { id: v.id }, body: { accountId: v.accountId } }),
      onSuccess: refreshOwn,
    }),
    removeKey: useMutation({
      mutationFn: (id: string) => api.call(route('pgp.removeKey'), { params: { id } }),
      onSuccess: refreshOwn,
    }),
    addToKeyring: useMutation({
      mutationFn: (armored: string) =>
        api.call(route('pgp.addToKeyring'), { body: { armored, source: 'manual', explicit: true } }),
      onSuccess: refreshRing,
    }),
    setVerified: useMutation({
      mutationFn: (v: { fingerprint: string; verified: boolean }) =>
        api.call(route('pgp.setVerified'), {
          params: { fingerprint: v.fingerprint },
          body: { verified: v.verified },
        }),
      onSuccess: refreshRing,
    }),
    removeFromKeyring: useMutation({
      mutationFn: (fingerprint: string) =>
        api.call(route('pgp.removeFromKeyring'), { params: { fingerprint } }),
      onSuccess: refreshRing,
    }),
  };
}

/** The key to write to each address, asked of the user's own keys and keyring (and the directory unless `local`). */
export async function lookupKeys(emails: string[], local: boolean) {
  const res = await api.call(route('pgp.lookup'), { body: { emails, local } });
  return res.results;
}

/** The user's key for sending from `email`: the newest that is not stale, the one made by the user first. */
export function ownKeyFor(keys: readonly OwnKey[] | undefined, email: string): OwnKey | null {
  const want = email.toLowerCase();
  const mine = (keys ?? []).filter((k) => k.emails.includes(want) && !k.stale);
  const created = (k: OwnKey) => new Date(k.keyCreatedAt ?? k.createdAt).getTime();
  return [...mine].sort((a, b) => Number(a.auto) - Number(b.auto) || created(b) - created(a))[0] ?? null;
}
