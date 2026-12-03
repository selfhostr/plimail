const port = (name: string, fallback: number): number => Number(process.env[name] ?? fallback);

/**
 * Where the lab listens on the host. Keep in sync with compose.yml, whose published ports read the same
 * PLIMAIL_LAB_* variables, so a second lab can run beside the shared one.
 */
export const lab = {
  host: '127.0.0.1',
  imap: { port: port('PLIMAIL_LAB_IMAP_PORT', 1143) },
  /** Same Dovecot, but through Toxiproxy so a test can cut, slow or freeze the connection. */
  imapProxied: { port: port('PLIMAIL_LAB_PROXIED_PORT', 1144) },
  /** ManageSieve (Pigeonhole), plain text: no STARTTLS in the lab. */
  managesieve: { port: port('PLIMAIL_LAB_MANAGESIEVE_PORT', 4190) },
  /** LMTP delivery into Dovecot: runs the user's active Sieve script (u1..u3, u5 and test users). */
  lmtp: { port: port('PLIMAIL_LAB_LMTP_PORT', 2424) },
  /** A second Dovecot that gets no inotify instance: IDLE hears of new mail only every 30 s (compose.yml). */
  noInotify: {
    imap: { port: port('PLIMAIL_LAB_NOINOTIFY_IMAP_PORT', 1145) },
    lmtp: { port: port('PLIMAIL_LAB_NOINOTIFY_LMTP_PORT', 2425) },
  },
  toxiproxyApi: `http://127.0.0.1:${port('PLIMAIL_LAB_TOXIPROXY_PORT', 8474)}`,
  /** Host ports Toxiproxy publishes for the proxies a test file creates for itself. */
  proxyPorts: { from: port('PLIMAIL_LAB_PROXY_FROM', 1150), to: port('PLIMAIL_LAB_PROXY_TO', 1199) },
  /** Where those proxies lead, as Toxiproxy's container sees it. */
  proxyUpstream: 'dovecot:143',
  smtp: { port: port('PLIMAIL_LAB_SMTP_PORT', 1025) },
  mailpitApi: `http://127.0.0.1:${port('PLIMAIL_LAB_MAILPIT_PORT', 8025)}`,
  postgresUrl: `postgres://plimail:plimail@127.0.0.1:${port('PLIMAIL_LAB_PG_PORT', 5433)}/plimail`,
  password: 'test',
  /** Folders every user has, with their SPECIAL-USE attribute. */
  specialUse: {
    Drafts: '\\Drafts',
    Sent: '\\Sent',
    Trash: '\\Trash',
    Junk: '\\Junk',
    Archive: '\\Archive',
  },
  bulkFolder: 'Bulk',
  bulkCount: 10_000,
} as const;
