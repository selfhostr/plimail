// The administration's reads and writes. Query keys start with the route id, like the rest of the app.
import { ApiError, route } from '@plimail/client';
import { type AiInstancePatch, type AuthEventFilter, ai } from '@plimail/contract';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { api } from '../app/api.ts';
import { plainError } from '../app/plain/plain.ts';
import { k } from '../settings/kit/strings.ts';
import type { Guard } from './person/identity.tsx';
import {
  type AdminUserX,
  createInviteRoute,
  createUserRoute,
  listUsersRoute,
  type RegistrationMode,
  revokeUserSessionsRoute,
  statusRoute,
  updateSettingsRoute,
  updateUserRoute,
} from './proposedRoutes.ts';
import { ad } from './strings.ts';

const PAGE = 100;

export const isForbidden = (err: unknown) => err instanceof ApiError && err.status === 403;
export const isMissing = (err: unknown) => err instanceof ApiError && err.status === 404;

/**
 * The server's own words when it has some (`Username already taken`), else a generic sentence. `newRoute`:
 * the route is one of `proposedRoutes.ts`, so a 404 means this server does not have it yet.
 */
export function errorText(err: unknown, newRoute = false): string {
  if (newRoute && isMissing(err)) return k.unavailable;
  if (err instanceof ApiError && err.code === 'reauth_required')
    return ad.backup.errors.reauth_required as string;
  if (err instanceof ApiError && err.code === 'password_required') return ad.email.passAgain;
  return plainError(err, k.saveError);
}

/** `username` or `recoveryEmail` contains every word of `q`, ignoring case. */
export function matchesUser(u: Pick<AdminUserX, 'username' | 'recoveryEmail'>, q: string): boolean {
  const hay = `${u.username} ${u.recoveryEmail ?? ''}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

export function useAdminUsers(q: string) {
  return useInfiniteQuery({
    queryKey: ['admin.listUsers', { q }],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      api.call(
        listUsersRoute,
        { query: { limit: String(PAGE), offset: String(pageParam), ...(q ? { q } : {}) } },
        { signal },
      ),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.users.length, 0);
      return loaded < last.total && last.users.length > 0 ? loaded : undefined;
    },
  });
}

export function useInvites() {
  return useQuery({
    queryKey: ['admin.listInvites'],
    queryFn: ({ signal }) => api.call(route('admin.listInvites'), { query: { limit: '200' } }, { signal }),
  });
}

export function useAdminSettings() {
  return useQuery({
    queryKey: ['admin.getSettings'],
    queryFn: ({ signal }) => api.call(route('admin.getSettings'), {}, { signal }),
  });
}

/** The mode as stored, else derived from `registration_open` by a server that does not know modes yet. */
export function registrationMode(settings: Record<string, string>): {
  mode: RegistrationMode;
  closedSupported: boolean;
} {
  const stored = settings.registration_mode;
  if (stored === 'open' || stored === 'invite' || stored === 'closed') {
    return { mode: stored, closedSupported: true };
  }
  return { mode: settings.registration_open === 'true' ? 'open' : 'invite', closedSupported: false };
}

export function useSetRegistrationMode(guard: Guard) {
  const qc = useQueryClient();
  return useMutation({
    // `registration_open` too, so a server that does not know modes yet still opens and closes.
    mutationFn: (mode: RegistrationMode) =>
      guard(() =>
        api.call(updateSettingsRoute, {
          body: { registration_mode: mode, registration_open: mode === 'open' },
        }),
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin.getSettings'] }),
  });
}

/**
 * What Plimail may connect to: a mail server that cannot encrypt (`allow_insecure_tls`), a machine of the instance's own
 * network (`allow_private_hosts`).
 */
export type ServerPolicy = 'allow_insecure_tls' | 'allow_private_hosts';

export function useServerPolicy(key: ServerPolicy, guard: Guard) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) =>
      guard(() => api.call(route('admin.updateSettings'), { body: { [key]: on } })),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin.getSettings'] }),
  });
}

export function useAdminStatus() {
  return useQuery({
    queryKey: ['admin.status'],
    queryFn: ({ signal }) => api.call(statusRoute, {}, { signal }),
    retry: false,
    // A server without the route is not asked again and again: the page follows `useHealth` instead.
    refetchInterval: (q) => (isMissing(q.state.error) ? false : 30_000),
  });
}

/** The public health route: for an admin it lists every account with its problem (INV-12). */
export function useHealth() {
  return useQuery({
    queryKey: ['system.health'],
    queryFn: ({ signal }) => api.call(route('system.health'), {}, { signal }),
    refetchInterval: 30_000,
  });
}

export function useVersion() {
  return useQuery({
    queryKey: ['system.version'],
    queryFn: ({ signal }) => api.call(route('system.version'), {}, { signal }),
  });
}

export function useAuthEvents(filter: AuthEventFilter) {
  return useInfiniteQuery({
    queryKey: ['admin.getAuthEvents', filter],
    placeholderData: keepPreviousData,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      api.call(
        route('admin.getAuthEvents'),
        { query: { ...filter, limit: String(PAGE), offset: String(pageParam) } },
        { signal },
      ),
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.events.length, 0);
      return loaded < last.total && last.events.length > 0 ? loaded : undefined;
    },
  });
}

/** Every write on a user refreshes the list and the audit log, which records it. */
function useUserMutation<V, R>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['admin.listUsers'] });
      void qc.invalidateQueries({ queryKey: ['adminAccounts.getUser'] });
      void qc.invalidateQueries({ queryKey: ['admin.getAuthEvents'] });
    },
  });
}

export type UserAction =
  | { kind: 'adminOn' | 'adminOff' | 'disable' | 'enable' | 'totp' | 'logout' | 'remove'; user: AdminUserX }
  | { kind: 'password'; user: AdminUserX; password: string };

/** Runs one action on a user. `logout` answers how many sessions it closed. */
export function useUserAction(guard: Guard) {
  const run = async (a: UserAction): Promise<number | undefined> => {
    const params = { id: a.user.id };
    switch (a.kind) {
      case 'adminOn':
      case 'adminOff':
        await api.call(updateUserRoute, { params, body: { isAdmin: a.kind === 'adminOn' } });
        return;
      case 'disable':
      case 'enable':
        await api.call(updateUserRoute, { params, body: { disabled: a.kind === 'disable' } });
        return;
      case 'totp':
        await api.call(route('admin.disableUserTotp'), { params });
        return;
      case 'logout':
        return (await api.call(revokeUserSessionsRoute, { params })).revoked;
      case 'remove':
        await api.call(route('admin.deleteUser'), { params });
        return;
      case 'password':
        await api.call(route('admin.setUserPassword'), { params, body: { password: a.password } });
        return;
    }
  };
  return useUserMutation((a: UserAction) => guard(() => run(a)));
}

export function useCreateUser(guard: Guard) {
  return useUserMutation((body: { username: string; password: string; isAdmin: boolean }) =>
    guard(() => api.call(createUserRoute, { body })),
  );
}

export function useCreateInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; expiresInDays: number }) => api.call(createInviteRoute, { body }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['admin.listInvites'] });
      void qc.invalidateQueries({ queryKey: ['admin.getAuthEvents'] });
    },
  });
}

export function useDeleteInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.call(route('admin.deleteInvite'), { params: { id } }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin.listInvites'] }),
  });
}

export function useSystemEmail() {
  return useQuery({
    queryKey: ['admin.getSystemEmail'],
    queryFn: ({ signal }) => api.call(route('admin.getSystemEmail'), {}, { signal }),
  });
}

export type SystemEmailForm = {
  host: string;
  port: number;
  user: string;
  pass: string;
  fromName: string;
  fromEmail: string;
};

export function useSaveSystemEmail(guard: Guard) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (f: SystemEmailForm) =>
      guard(() =>
        api.call(route('admin.saveSystemEmail'), {
          body: {
            host: f.host,
            port: f.port,
            user: f.user,
            fromName: f.fromName,
            fromEmail: f.fromEmail,
            // Empty keeps the stored password, for the same server, port and user.
            ...(f.pass ? { pass: f.pass } : {}),
          },
        }),
      ),
    // Not waited for: the form starts again once it is there, and would miss its own success.
    onSettled: () => void qc.invalidateQueries({ queryKey: ['admin.getSystemEmail'] }),
  });
}

/** Checks the stored configuration against the SMTP server: connection and sign-in, no mail is sent. */
export function useTestSystemEmail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.call(route('admin.testSystemEmail'), {}),
    // The server remembers the last try: the state follows it.
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin.getSystemEmail'] }),
  });
}

export function useDeleteSystemEmail(guard: Guard) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => guard(() => api.call(route('admin.deleteSystemEmail'), {})),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['admin.getSystemEmail'] }),
  });
}

// ── Backup and restore ─────────────────────────────────────────────────────

export function useBackupReauth() {
  return useQuery({
    queryKey: ['admin.backupReauth'],
    queryFn: ({ signal }) => api.call(route('admin.backupReauth'), {}, { signal }),
  });
}

export function useBackupConfirm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { password?: string; totpCode?: string }) =>
      api.call(route('admin.backupConfirm'), { body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['admin.backupReauth'] }),
  });
}

/** What a backup made now would meet: the files of the chat, and the most this server restores. */
export function useBackupCheck() {
  return useQuery({
    queryKey: ['admin.backupCheck'],
    queryFn: () => api.call(route('admin.backupCheck')),
    // Nothing depends on it: without an answer the page only says less.
    retry: false,
    staleTime: 0,
  });
}

export function useBackupPrepare() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { includeSecrets: boolean; includeChatFiles: boolean; passphrase: string }) =>
      api.call(route('admin.backupPrepare'), { body }),
    // A refusal for a lapsed confirmation sends the page back to the confirmation.
    onError: () => qc.invalidateQueries({ queryKey: ['admin.backupReauth'] }),
  });
}

const aiInstanceKey = [ai.getInstance.id] as const;

/** The instance's account of the assistant (`ai.getInstance`): never its key, only whether one is stored. */
export function useAiInstance() {
  return useQuery({
    queryKey: aiInstanceKey,
    queryFn: ({ signal }) => api.call(ai.getInstance, {}, { signal }),
  });
}

export function useUpdateAiInstance() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: AiInstancePatch) => api.call(ai.updateInstance, { body }),
    onSuccess: (data) => {
      qc.setQueryData(aiInstanceKey, data);
      // What users see (the instance's account, the providers of their own) follows.
      void qc.invalidateQueries({ queryKey: [ai.getSettings.id] });
      // So does the transcription, on the same account unless it has its own.
      void qc.invalidateQueries({ queryKey: ['chatAdmin.getTranscription'] });
    },
  });
}
