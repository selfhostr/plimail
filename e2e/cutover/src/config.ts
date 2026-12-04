import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export type CutoverConfig = {
  /** Docker Compose project of the private stack. */
  project: string;
  legacyPort: number;
  newPort: number;
  pgPort: number;
  imapPort: number;
  caldavPort: number;
  /** The lab's shared Mailpit: SMTP as the backends reach it, API as this script reaches it. */
  smtpPort: number;
  mailpitApi: string;
  /**
   * The SMTP host both backends store (the lab's Mailpit, published on every address of the host): the
   * Docker bridge gateway, which the old backend's container and the new backend on the host both reach.
   */
  mailHost: string;
  /**
   * The private Dovecot and Radicale as both backends store them: the containers' own address on the
   * stack's network and their internal ports. The old backend's container and the host both reach it,
   * while the published ports stay on 127.0.0.1 (a container cannot reach those). Set by `stackUp`.
   */
  imapServer: { host: string; port: number };
  caldavServer: { host: string; port: number };
  /** The lab mailbox of the stack's private Dovecot. */
  mailUser: string;
  mailPassword: string;
  /** Directory of the `apps/api` the new backend runs from (another worktree for the real engine). */
  newApiDir: string;
  encryptionKey: string;
  sessionSecret: string;
  dbPassword: string;
  /** Run the reverse cutover (new writes, old reads) too. */
  reverse: boolean;
  /** Leave the stack up at the end (for debugging); `down -v` otherwise. */
  keep: boolean;
  /** Markdown report path. */
  reportPath: string;
};

function dockerGateway(): string {
  try {
    return execFileSync(
      'docker',
      ['network', 'inspect', 'bridge', '-f', '{{(index .IPAM.Config 0).Gateway}}'],
      {
        encoding: 'utf8',
      },
    ).trim();
  } catch {
    return '172.17.0.1';
  }
}

function int(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return !['0', 'false', 'no', 'off'].includes(value.toLowerCase());
}

export function loadCutoverConfig(env: Record<string, string | undefined> = process.env): CutoverConfig {
  return {
    project: env.COMPOSE_PROJECT_NAME || 'rox-cutover',
    legacyPort: int(env.LEGACY_HTTP_PORT, 33000),
    newPort: int(env.CUTOVER_NEW_PORT, 33100),
    pgPort: int(env.CUTOVER_PG_PORT, 35433),
    imapPort: int(env.CUTOVER_IMAP_PORT, 31143),
    caldavPort: int(env.LEGACY_CALDAV_PORT, 35232),
    smtpPort: int(env.CUTOVER_SMTP_PORT, 1025),
    mailpitApi: env.CUTOVER_MAILPIT_API || 'http://127.0.0.1:8025',
    mailHost: env.CUTOVER_MAIL_HOST || dockerGateway(),
    // CUTOVER_SERVER_HOST: where a backend in a container reaches the lab's published ports (the bridge
    // gateway, for deploy/cutover/rehearsal); `stackUp` sets both itself for cutover-check.
    imapServer: { host: env.CUTOVER_SERVER_HOST || '127.0.0.1', port: int(env.CUTOVER_IMAP_PORT, 31143) },
    caldavServer: { host: env.CUTOVER_SERVER_HOST || '127.0.0.1', port: int(env.LEGACY_CALDAV_PORT, 35232) },
    mailUser: env.CUTOVER_MAIL_USER || 'u7',
    mailPassword: env.CUTOVER_MAIL_PASSWORD || 'test',
    newApiDir: path.resolve(env.CUTOVER_NEW_API_DIR || path.join(REPO_ROOT, 'apps/api')),
    // A fresh key per run, given to both backends: what is encrypted by one must open with the other.
    encryptionKey: env.CUTOVER_ENCRYPTION_KEY || randomBytes(32).toString('hex'),
    sessionSecret: env.CUTOVER_SESSION_SECRET || randomBytes(24).toString('hex'),
    dbPassword: env.CUTOVER_DB_PASSWORD || 'cutover-check',
    reverse: flag(env.CUTOVER_REVERSE, true),
    keep: flag(env.CUTOVER_KEEP, false),
    reportPath: path.resolve(env.CUTOVER_REPORT || path.join(REPO_ROOT, 'e2e/cutover/out/report.md')),
  };
}
