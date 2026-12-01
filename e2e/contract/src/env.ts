import { lab } from '@plimail/lab';

/** Everything the contract run reads from the environment, with the defaults of e2e/README.md. */
export type ContractEnv = {
  /** The backend under test, without a trailing slash. */
  baseUrl: string;
  /** `legacy`: the old backend, where fixtures marked `legacySkip` are skipped. */
  target: 'legacy' | 'new';
  /** Admin of the backend under test: registered as its first user, or signed in if it exists. */
  adminUser: string;
  adminPassword: string;
  /** The lab mail account, as the backend under test reaches it. */
  mail: {
    host: string;
    imapPort: number;
    smtpPort: number;
    user: string;
    password: string;
    address: string;
  };
  /**
   * The CalDAV server of e2e/legacy (Radicale): `url` as the backend reaches it, `hostUrl` as this
   * process reaches it (to create the test calendar). Radicale there accepts any password.
   */
  caldav: { url: string; hostUrl: string; user: string; password: string };
  /** Append this run's messages to the lab INBOX first (through @plimail/lab, on the host ports). */
  seed: boolean;
  /** Send each session route once without a cookie and expect a 401. */
  authProbe: boolean;
  /** How long to wait for the seeded messages to show up through the API. */
  syncTimeoutMs: number;
  /** Write the JSON report here when set. */
  reportFile: string | undefined;
};

type Source = Record<string, string | undefined>;

function int(source: Source, key: string, fallback: number): number {
  const raw = source[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${key} must be a whole number, got "${raw}"`);
  return value;
}

function target(raw: string | undefined): 'legacy' | 'new' {
  if (raw === undefined || raw === '' || raw === 'legacy') return 'legacy';
  if (raw === 'new') return 'new';
  throw new Error(`CONTRACT_TARGET must be legacy or new, got "${raw}"`);
}

export function readEnv(source: Source = process.env): ContractEnv {
  // u5: the lab mailbox nothing else uses (lab:seed fills u1, the lab's own tests use u2 to u4).
  const mailUser = source.CONTRACT_MAIL_USER || 'u5';
  const address = source.CONTRACT_MAIL_ADDRESS || `${mailUser}@lab.test`;
  return {
    baseUrl: (source.CONTRACT_BASE_URL || 'http://localhost:13000').replace(/\/+$/, ''),
    target: target(source.CONTRACT_TARGET),
    adminUser: source.CONTRACT_ADMIN_USER || 'contract-admin',
    adminPassword: source.CONTRACT_ADMIN_PASSWORD || 'contract-admin-password',
    mail: {
      host: source.CONTRACT_MAIL_HOST || 'host.docker.internal',
      imapPort: int(source, 'CONTRACT_IMAP_PORT', lab.imap.port),
      smtpPort: int(source, 'CONTRACT_SMTP_PORT', lab.smtp.port),
      user: mailUser,
      password: source.CONTRACT_MAIL_PASSWORD || lab.password,
      address,
    },
    caldav: {
      url: source.CONTRACT_CALDAV_URL || 'http://radicale:5232/',
      hostUrl: source.CONTRACT_CALDAV_HOST_URL || 'http://localhost:15232/',
      // The mail address as the CalDAV login: the old backend then sends invitations from that account.
      user: address,
      password: source.CONTRACT_MAIL_PASSWORD || lab.password,
    },
    seed: source.CONTRACT_SEED !== '0',
    authProbe: source.CONTRACT_AUTH_PROBE !== '0',
    syncTimeoutMs: int(source, 'CONTRACT_SYNC_TIMEOUT_MS', 90_000),
    reportFile: source.CONTRACT_REPORT || undefined,
  };
}
