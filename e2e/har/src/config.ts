/** Everything the journey needs from the environment. Defaults match `pnpm lab:up` and the legacy stack. */

/**
 * Lab mailboxes of the journey (lab #81): `u6` records the old backend (`legacy.har.json`), `u7` is the
 * replay's against the new one (`pnpm diff:g2`), so the two never share a mailbox. Nothing else uses them.
 */
export const LEGACY_LAB_USER = 'u6';
export const NEW_LAB_USER = 'u7';

const labUser = process.env.LAB_USER ?? LEGACY_LAB_USER;
const caldavUser = process.env.LAB_CALDAV_USER ?? labUser;

export const config = {
  /** The Plimail instance under test. Replay against the new backend by changing only this. */
  baseURL: (process.env.BASE_URL ?? 'http://localhost:13000').replace(/\/$/, ''),
  /** Plimail account created (and given a TOTP secret) by the journey. Needs a fresh database. */
  username: process.env.E2E_USERNAME ?? 'e2e',
  password: process.env.E2E_PASSWORD ?? 'Passw0rd-e2e-test',
  /** Lab mailbox as seen from the host (used to seed messages and read Mailpit). */
  imapSeed: {
    host: process.env.LAB_IMAP_HOST ?? '127.0.0.1',
    port: Number(process.env.LAB_IMAP_PORT ?? 1143),
    user: labUser,
    password: process.env.LAB_PASSWORD ?? 'test',
  },
  /** Empty the mailbox's folders before seeding (`LAB_RESET=0` keeps them). */
  resetMailbox: process.env.LAB_RESET !== '0',
  mailpitURL: (process.env.LAB_MAILPIT_URL ?? 'http://localhost:8025').replace(/\/$/, ''),
  /** Servers as seen from the Plimail backend (usually the lab compose service names). */
  mail: {
    address: process.env.LAB_ADDRESS ?? `${labUser}@lab.test`,
    imapHost: process.env.LAB_BACKEND_IMAP_HOST ?? 'host.docker.internal',
    imapPort: process.env.LAB_BACKEND_IMAP_PORT ?? '1143',
    smtpHost: process.env.LAB_BACKEND_SMTP_HOST ?? 'host.docker.internal',
    smtpPort: process.env.LAB_BACKEND_SMTP_PORT ?? '1025',
  },
  /**
   * The CalDAV calendar of e2e/legacy's Radicale (the lab has none; any password is accepted there):
   * `caldavUrl` as the backend reaches it, `caldavHostUrl` as this process reaches it, to create it.
   */
  caldavUrl: process.env.LAB_CALDAV_URL ?? `http://radicale:5232/${caldavUser}/lab/`,
  caldavHostUrl: process.env.LAB_CALDAV_HOST_URL ?? `http://localhost:15232/${caldavUser}/lab/`,
  caldavUser,
  caldavPassword: process.env.LAB_CALDAV_PASSWORD ?? 'test',
  /** Where the raw recording goes (never committed). */
  rawDir: process.env.HAR_RAW_DIR ?? 'recordings/raw',
};
