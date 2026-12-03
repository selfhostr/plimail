// What the Sieve groups share: the status query, the accounts that can use it, the error texts, and the
// save flow with its confirmations (an active script that is not Plimail's, a script edited by hand).
import { ApiError, route } from '@plimail/client';
import type { SieveRule, SieveStatus, SieveVacation } from '@plimail/contract';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import type { z } from 'zod';
import { useAnnounce } from '../../a11y/announce.ts';
import { api, useAccounts } from '../../app/api.ts';
import { ConfirmDialog, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { ForwardReauthDialog, needsReauth } from './ForwardReauth.tsx';
import { rt } from './strings.ts';

export type SieveRuleT = z.infer<typeof SieveRule>;
export type SieveVacationT = z.infer<typeof SieveVacation>;
export type SieveSupported = z.infer<typeof SieveStatus>;

/** The mail accounts the server filters can reach: IMAP, enabled, not OAuth. */
export function useSieveAccounts() {
  const accounts = useAccounts();
  return {
    ...accounts,
    sieve: (accounts.data ?? []).filter(
      (a) => a.protocol === 'imap' && a.enabled !== false && !a.oauth_provider,
    ),
  };
}

export const sieveKey = (accountId: string) => ['sieve.status', { accountId }] as const;

export function useSieveStatus(accountId: string) {
  return useQuery({
    queryKey: sieveKey(accountId),
    queryFn: ({ signal }) => api.call(route('sieve.status'), { params: { accountId } }, { signal }),
    enabled: accountId !== '',
  });
}

/** A section that cannot load: unavailable when the server has no such route yet, else a plain failure. */
export function loadErrorText(err: unknown): string {
  return err instanceof ApiError && err.status === 404 ? k.unavailable : k.loadError;
}

export function reasonText(reason: string): string {
  return rt.reasons[reason] ?? rt.reasonOther;
}

export function sieveErrorText(err: unknown): string {
  if (!(err instanceof ApiError)) return rt.errors.generic;
  const body = err.body as { index?: number } | null;
  if (err.status === 404) return k.unavailable;
  if (err.status === 503) return rt.errors.readOnly;
  if (err.status === 429) return rt.errors.rateLimited;
  if (err.status === 502) return err.code === 'sieve_auth_failed' ? rt.errors.authFailed : rt.errors.upstream;
  if (err.status === 422) return rt.errors.rejected(err.message);
  switch (err.code) {
    case 'invalid_rule':
      return rt.errors.invalidRule(body?.index);
    case 'invalid_vacation':
      return rt.errors.invalidVacation;
    case 'unknown_folder':
      return rt.errors.unknownFolder;
    case 'extension_missing':
      return rt.errors.extension;
    case 'no_trash':
      return rt.errors.noTrash;
    case 'stale':
      return rt.errors.stale;
    case 'plimail_edited':
      return rt.errors.edited;
    case 'redirect_loop':
      return rt.errors.redirectLoop(body?.index);
    case 'too_many_redirects':
      return rt.errors.tooManyRedirects;
    default:
      return rt.errors.generic;
  }
}

export type Flags = {
  activate?: boolean;
  replaceActive?: boolean;
  overwrite?: boolean;
  /** The account password, for a new forward target. */
  currentPassword?: string;
};
type Conflict = {
  code: 'other_active' | 'plimail_edited' | 'not_plimail';
  active?: string;
  name?: string;
  flags: Flags;
};

/**
 * Runs a save and asks before anything it cannot undo: adding an include to the user's own active script,
 * replacing it, or overwriting a script edited by hand. Nothing is written before the answer (the server
 * answers 409 first), and the request is sent again with the flag the user agreed to.
 */
export function useSieveSave(
  accountId: string,
  status: SieveSupported,
  send: (flags: Flags) => Promise<{ warnings: string | null }>,
  /** False: a script edited by hand is never offered for overwriting (the full filters editor). */
  opts: { canOverwrite?: boolean; onSaved?: () => void; onStale?: () => void } = {},
) {
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Read out where the user is, not only where the text shows.
  useAnnounce(notice);
  const [confirm, setConfirm] = useState<'include' | Conflict | null>(null);
  const [reauth, setReauth] = useState<{ flags: Flags; wrong: boolean } | null>(null);

  async function attempt(flags: Flags) {
    setConfirm(null);
    setReauth(null);
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      const out = await send(flags);
      setNotice(out.warnings ? rt.savedWarn(out.warnings) : rt.saved);
      opts.onSaved?.();
      await qc.invalidateQueries({ queryKey: sieveKey(accountId) });
    } catch (err) {
      const body = err instanceof ApiError ? (err.body as { active?: string; name?: string } | null) : null;
      const auth = needsReauth(err);
      if (auth) {
        const { currentPassword: _, ...rest } = flags;
        setReauth({ flags: rest, wrong: auth === 'wrong_password' });
        return;
      }
      if (err instanceof ApiError && err.code === 'stale') {
        opts.onStale?.();
        await qc.invalidateQueries({ queryKey: sieveKey(accountId) });
      }
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        (err.code === 'other_active' ||
          ((err.code === 'plimail_edited' || err.code === 'not_plimail') && opts.canOverwrite !== false))
      ) {
        setConfirm({
          code: err.code,
          ...(body?.active ? { active: body.active } : {}),
          ...(body?.name ? { name: body.name } : {}),
          flags,
        });
      } else {
        setError(sieveErrorText(err));
      }
    } finally {
      setPending(false);
    }
  }

  function start() {
    if (status.otherActive && status.canInclude !== false) setConfirm('include');
    else void attempt({});
  }

  let dialog: ReactNode = null;
  const close = () => setConfirm(null);
  if (confirm === 'include') {
    dialog = (
      <ConfirmDialog
        open
        title={rt.includeTitle}
        body={rt.includeBody(status.otherActive ?? '')}
        confirmLabel={rt.includeConfirm}
        onConfirm={() => void attempt({})}
        onCancel={close}
      />
    );
  } else if (confirm?.code === 'other_active') {
    const active = confirm.active ?? status.otherActive ?? status.active ?? '';
    const flags = confirm.flags;
    dialog = (
      <ConfirmDialog
        open
        title={rt.replaceTitle}
        body={rt.replaceBody(active)}
        confirmLabel={rt.replaceConfirm}
        onConfirm={() => void attempt({ ...flags, replaceActive: true })}
        onCancel={close}
      >
        <TextButton onPress={() => void attempt({ ...flags, activate: false })}>{rt.storeOnly}</TextButton>
      </ConfirmDialog>
    );
  } else if (confirm) {
    const flags = confirm.flags;
    const edited = confirm.code === 'plimail_edited';
    dialog = (
      <ConfirmDialog
        open
        title={edited ? rt.editedTitle : rt.notPlimailTitle(confirm.name ?? '')}
        body={edited ? rt.editedBody : rt.notPlimailBody(confirm.name ?? '')}
        confirmLabel={rt.editedConfirm}
        onConfirm={() => void attempt({ ...flags, overwrite: true })}
        onCancel={close}
      />
    );
  }

  if (reauth) {
    dialog = (
      <ForwardReauthDialog
        wrong={reauth.wrong}
        onSubmit={(currentPassword) => void attempt({ ...reauth.flags, currentPassword })}
        onCancel={() => setReauth(null)}
      />
    );
  }

  return { start, pending, error, notice, dialog };
}
