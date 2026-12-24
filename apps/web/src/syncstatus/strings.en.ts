import { formatNumber, type Shape } from '../i18n/core.ts';
import type { ts as fr } from './strings.ts';

const n = (count: number) => formatNumber(count);

export const ts: Shape<typeof fr> = {
  title: 'Sync status',
  sub: 'What the server knows about each account, folder by folder. A value the server has not read recently is marked as such.',
  nav: 'Sync status',
  paletteKeywords: 'sync status health idle account error folders',

  live: {
    label: 'Live updates',
    on: 'Connected',
    down: 'Disconnected: what is shown may be out of date',
  },

  level: { ok: 'Synced', warn: 'Needs attention', error: 'Error', off: 'Disabled' },

  state: {
    off: 'Account disabled, nothing is syncing.',
    firstSync: 'First sync in progress.',
    never: 'Never synced.',
    stale: (age: string) => `No successful sync for ${age}.`,
    cooldown: (time: string) => `Next connection attempt at ${time}.`,
    reconnecting: 'Reconnecting.',
    stopped: 'Sync stopped.',
    liveDown: 'The connection to Plimail is down: the status may be out of date.',
    syncedAgo: (age: string) => `Synced ${age}`,
  },

  mode: {
    label: 'Mode',
    idle: 'IDLE active',
    idleHint: 'The server notifies as soon as a message arrives.',
    poll: 'Polling',
    pollEvery: (sec: number) => `Polling every ${sec} s`,
    pollHint: 'The server is queried at a fixed interval: a message may arrive a little late.',
    unknown: 'Unknown',
    unknownHint: 'The server does not report the connection mode yet.',
    disconnected: 'Not connected',
  },

  lastSync: 'Last successful sync',
  stateLabel: 'Status',
  never: 'Never',
  unknown: 'Unknown',

  ago: {
    now: 'just now',
    minutes: (m: number) => `${m} min ago`,
    hours: (h: number) => `${h} h ago`,
    on: (day: string, time: string) => `on ${day} at ${time}`,
  },
  duration: {
    minutes: (m: number) => `${m} min`,
    hours: (h: number) => `${h} h`,
    days: (d: number) => (d === 1 ? '1 day' : `${d} days`),
  },

  backfill: {
    label: 'Fetching history',
    progress: (synced: number, total: number | null) =>
      total === null ? `${n(synced)} messages` : `${n(synced)} of ${n(total)} messages`,
    starting: 'Starting…',
  },

  actions: {
    syncNow: 'Sync now',
    syncing: 'Sync requested',
    reconnect: 'Reconnect',
    reconnecting: 'Reconnecting…',
    retry: 'Try again',
    password: 'Change the password',
    reauth: 'Sign in to the provider again',
    settings: 'Open the account settings',
    resyncFolder: (folder: string) => `Resync ${folder}`,
    stillFailing: 'The connection is still failing.',
    connected: 'Connected.',
    failed: 'The request did not go through.',
  },

  errors: {
    title: 'Recent errors',
    none: 'No recent errors.',
    unavailable: 'The error history is not provided by the server yet.',
  },

  folders: {
    title: 'Folders',
    toggle: (count: number) => `Folders (${count})`,
    folder: 'Folder',
    server: 'Server',
    local: 'Plimail',
    lastSync: 'Last sync',
    check: 'Status',
    empty: 'No folders.',
    loadError: 'Could not load the folders.',
    total: (total: string, unread: string) => `${total} · ${unread} unread`,
    notKnown: 'Not read yet',
    stale: 'Old reading',
    staleHint: 'The last reading from the server is old: this number may have changed.',
    cached: 'cached',
    ok: 'Up to date',
    mismatch: 'Mismatch, resync planned',
    mismatchHint: 'The server and Plimail do not count the same number of messages: a resync is planned.',
    notSynced: 'Not synced',
    waiting: 'Accounts cannot be checked',
  },

  loadError: 'Could not load the accounts.',
  noAccounts: 'No mail accounts.',
  focus: (name: string) => `${name}: sync status`,

  dot: (name: string, label: string) => `${name}: ${label}`,

  causes: {
    auth_failed: {
      title: 'Password refused',
      hint: 'The server refuses the username or password. Enter it again in the account settings.',
    },
    oauth_reauth: {
      title: 'Authorization expired',
      hint: 'The provider asks you to sign in again to give Plimail access back.',
    },
    oauth_app_config: {
      title: 'Sign-in not set up correctly',
      hint: 'The provider refuses the application configured on this Plimail server. Contact the administrator.',
    },
    ms_imap_disabled_personal: {
      title: 'IMAP disabled at Microsoft',
      hint: 'Turn on IMAP in the Outlook.com settings, then reconnect the account.',
    },
    ms_imap_disabled_work: {
      title: 'IMAP disabled by the organization',
      hint: 'Your organization’s Microsoft 365 administrator must allow IMAP for this account.',
    },
    connection: {
      title: 'Server unreachable',
      hint: 'Plimail cannot reach the IMAP server. It retries on its own; you can also reconnect now.',
    },
  },

  reasons: {
    auth_refused: 'The server refused the login: check the user name and password.',
    oauth_sign_in: 'The sign-in with the provider no longer works: sign in again.',
    oauth_app: 'The provider refused the app itself: an administrator must fix its configuration.',
    imap_disabled: 'The provider accepted the sign-in but IMAP access is turned off for this mailbox.',
    unreachable: 'The server could not be reached: unknown host, connection refused or network unreachable.',
    connection_lost: 'The connection to the server was closed or reset.',
    timeout: 'The server did not answer in time.',
    tls: 'The secure connection failed: TLS certificate or protocol error.',
    server_busy: 'The server refused the connection for now: too many connections or a rate limit.',
    unknown: 'The sync failed for another reason.',
  },

  notices: {
    button: 'Notifications',
    unreadSuffix: (count: number) => `, ${count} unread`,
    title: 'Notifications',
    markAllRead: 'Mark all as read',
    clear: 'Clear',
    empty: 'Nothing to report.',
    unread: 'Unread',
    accountError: (name: string, cause: string) => `${name}: ${cause}`,
    scheduledFailed: 'Scheduled send failed',
    scheduledUncertain: 'Scheduled send uncertain',
    scheduledUncertainHint: 'The server did not confirm the send: check before sending again.',
    shareMoved: (calendar: string, address: string) =>
      `The sharing of “${calendar}” with ${address} moves to another person, who proved this address`,
    shareAsk: (calendar: string, address: string) =>
      `Someone else proved ${address}: who is “${calendar}” for?`,
    ruleFailed: (rule: string) => `Rule failed: ${rule}`,
    newSignIn: 'New sign-in by QR code',
    security: {
      password_changed: 'Password changed',
      passkey_added: 'Passkey added',
      totp_enabled: 'Two-factor authentication turned on',
      totp_disabled: 'Two-factor authentication turned off',
      still_acting: 'Your access changed: check what still acts for you',
    } as Record<string, string>,
    aiQuota: 'AI assistant quota reached',
    unknown: 'New notification',
    update: (version: string) => `Plimail ${version} is available`,
    updateHint: (current: string) => `Installed version: ${current}.`,
    open: 'View',
    releaseNotes: 'Release notes',
    noSubject: '(no subject)',
  },
};
