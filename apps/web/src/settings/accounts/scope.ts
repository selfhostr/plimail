// Whose accounts the lists and dialogs of this folder work on: the signed-in person's (the default), or those of
// someone an administrator helps (admin/person/accounts.ts). One set of screens and one form logic; only where the
// calls go, what they answer to a refusal, and a few words differ.
import { type CallInput, type CallResult, type RouteById, route } from '@plimail/client';
import { createContext, useContext } from 'react';
import { type Account, accountsQuery, api } from '../../app/api.ts';

/** What the lists and the form read of a mail account. The rest is the person's own business. */
export type MailAccount = Pick<
  Account,
  | 'id'
  | 'name'
  | 'sender_name'
  | 'email_address'
  | 'color'
  | 'protocol'
  | 'imap_host'
  | 'imap_port'
  | 'imap_tls'
  | 'imap_skip_tls_verify'
  | 'smtp_host'
  | 'smtp_port'
  | 'smtp_tls'
  | 'auth_user'
  | 'smtp_auth_user'
  | 'oauth_provider'
  | 'enabled'
  | 'sync_status'
  | 'sync_error_code'
> &
  Partial<Pick<Account, 'include_in_unified_inbox' | 'verified' | 'verification'>> & {
    /** Only told to an administrator, who has to type that password again too. */
    smtp_own_password?: boolean;
  };

export type DavAccount = {
  id: string;
  name: string;
  serverUrl: string;
  username: string;
  lastSyncAt: string | null;
  /** In words. */
  lastError: string | null;
  calendarCount?: number;
  bookCount?: number;
  /** Not told to an administrator. */
  contactCount?: number;
  intervalMin?: number;
};

export type DavValues = {
  name: string;
  serverUrl: string;
  username: string;
  password: string;
  interval: string;
};

export type DavOutcome = { ok: boolean; error?: string | undefined };

export type DavOps = {
  key: readonly unknown[];
  list: (signal: AbortSignal) => Promise<readonly DavAccount[]>;
  add: (v: DavValues) => Promise<unknown>;
  update: (id: string, v: DavValues) => Promise<unknown>;
  sync: (id: string) => Promise<DavOutcome>;
  remove: (id: string) => Promise<unknown>;
  /** Signs in and looks, without a sync. */
  test?: (id: string) => Promise<DavOutcome>;
};

export type AccountsScope = {
  /** The signed-in person's: with their identities, unified inbox, address proof and status page. */
  own: boolean;
  mail: {
    key: readonly unknown[];
    list: (signal: AbortSignal) => Promise<readonly MailAccount[]>;
    autodiscover: (email: string) => Promise<CallResult<RouteById<'accounts.autodiscover'>>>;
    test: (
      body: CallInput<RouteById<'accounts.test'>>['body'],
    ) => Promise<CallResult<RouteById<'accounts.test'>>>;
    create: (body: CallInput<RouteById<'accounts.create'>>['body']) => Promise<MailAccount>;
    update: (id: string, body: CallInput<RouteById<'accounts.update'>>['body']) => Promise<MailAccount>;
    /** `stopFilters`: also what Plimail runs on the mail server. */
    remove: (id: string, stopFilters: boolean) => Promise<CallResult<RouteById<'accounts.delete'>>>;
    /** Sends the code that proves the address; the server reads it back from the mailbox by itself. */
    verify: (id: string) => Promise<unknown>;
    /** Types the code the server did not find: only the person, who has it in their mailbox. */
    confirm?: (id: string, code: string) => Promise<unknown>;
    reconnect: (
      id: string,
    ) => Promise<{ connection?: 'connected' | 'connecting' | 'failed'; code?: string | null | undefined }>;
  };
  dav: {
    discoverKey: (accountId: string) => readonly unknown[];
    discover: (accountId: string, signal: AbortSignal) => Promise<CallResult<RouteById<'dav.discover'>>>;
    mailKey: readonly unknown[];
    mailAccounts: (signal: AbortSignal) => Promise<CallResult<RouteById<'calendar.listMailAccounts'>>>;
    calendarFromMail: (body: CallInput<RouteById<'calendar.addAccountFromMail'>>['body']) => Promise<unknown>;
    contactsFromMail: (body: CallInput<RouteById<'addressBooks.addAccount'>>['body']) => Promise<unknown>;
  };
  caldav: DavOps;
  carddav: DavOps;
  /** Nothing is pushed about someone else's accounts: their lists are read again on their own. */
  poll?: { connecting: number; idle: number };
  /** A refusal in the scope's own words, when it has some. */
  why?: (err: unknown) => string | null;
  words?: {
    mailEmpty: string;
    davEmpty: string;
    removeMail: (name: string, email: string) => string;
    /** Why a Microsoft account cannot be added from here. */
    microsoft: string;
    fromMail: string;
    senderHint: string;
    codeSent: string;
  };
};

/** What the form of a new CalDAV or CardDAV account sends. */
export const davBody = (v: DavValues) => ({
  serverUrl: v.serverUrl.trim(),
  username: v.username.trim(),
  password: v.password,
  ...(v.name.trim() && { name: v.name.trim() }),
});

/** What the form of a saved one sends: only what was typed. */
export const davChanges = (v: DavValues) => ({
  ...(v.name.trim() && { name: v.name.trim() }),
  ...(v.password && { password: v.password }),
});

const interval = (v: DavValues) => (/^\d+$/.test(v.interval) ? { intervalMin: Number(v.interval) } : {});

export const ownAccounts: AccountsScope = {
  own: true,
  mail: {
    key: accountsQuery().queryKey,
    list: (signal) => accountsQuery().queryFn({ signal }),
    autodiscover: (email) => api.call(route('accounts.autodiscover'), { body: { email } }),
    test: (body) => api.call(route('accounts.test'), { body }),
    create: (body) => api.call(route('accounts.create'), { body }),
    update: (id, body) => api.call(route('accounts.update'), { params: { id }, body }),
    remove: (id, stopFilters) =>
      api.call(route('accounts.delete'), {
        params: { id },
        query: stopFilters ? { serverFilters: 'off' } : {},
      }),
    verify: (id) => api.call(route('accounts.sendVerification'), { params: { id } }),
    confirm: (id, code) =>
      api.call(route('accounts.confirmVerification'), { params: { id }, body: { code } }),
    reconnect: async (id) => {
      const r = await api.call(route('accounts.reconnect'), { params: { id }, query: { wait: '1' } });
      if (!('connection' in r)) return {};
      return { connection: r.connection, ...(r.connection === 'failed' && { code: r.code }) };
    },
  },
  dav: {
    discoverKey: (accountId) => ['dav.discover', accountId],
    discover: (accountId, signal) => api.call(route('dav.discover'), { body: { accountId } }, { signal }),
    mailKey: ['calendar.listMailAccounts'],
    mailAccounts: (signal) => api.call(route('calendar.listMailAccounts'), {}, { signal }),
    calendarFromMail: (body) => api.call(route('calendar.addAccountFromMail'), { body }),
    contactsFromMail: (body) => api.call(route('addressBooks.addAccount'), { body }),
  },
  caldav: {
    key: ['calendar.listAccounts'],
    list: (signal) => api.call(route('calendar.listAccounts'), {}, { signal }),
    add: (v) => api.call(route('calendar.addAccount'), { body: davBody(v) }),
    update: (id, v) =>
      api.call(route('calendar.updateAccount'), {
        params: { id },
        body: { ...davChanges(v), ...interval(v) },
      }),
    sync: (id) => api.call(route('calendar.syncAccount'), { params: { id } }),
    remove: (id) => api.call(route('calendar.removeAccount'), { params: { id } }),
  },
  carddav: {
    key: ['addressBooks.listAccounts'],
    list: (signal) => api.call(route('addressBooks.listAccounts'), {}, { signal }),
    add: (v) => api.call(route('addressBooks.addAccount'), { body: davBody(v) }),
    update: (id, v) => api.call(route('addressBooks.updateAccount'), { params: { id }, body: davChanges(v) }),
    sync: (id) => api.call(route('addressBooks.syncAccount'), { params: { id } }),
    remove: (id) => api.call(route('addressBooks.removeAccount'), { params: { id } }),
  },
};

export const AccountsScopeContext = createContext<AccountsScope>(ownAccounts);
export const useAccountsScope = () => useContext(AccountsScopeContext);
