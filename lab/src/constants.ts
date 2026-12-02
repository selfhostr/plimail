/** Where the lab listens on the host. Keep in sync with compose.yml. */
export const lab = {
  host: '127.0.0.1',
  imap: { port: 1143 },
  /** Same Dovecot, but through Toxiproxy so a test can cut, slow or freeze the connection. */
  imapProxied: { port: 1144 },
  /** ManageSieve (Pigeonhole), plain text: no STARTTLS in the lab. */
  managesieve: { port: 4190 },
  /** LMTP delivery into Dovecot: runs the user's active Sieve script (u1..u3 and u5 only). */
  lmtp: { port: 2424 },
  toxiproxyApi: 'http://127.0.0.1:8474',
  smtp: { port: 1025 },
  mailpitApi: 'http://127.0.0.1:8025',
  postgresUrl: 'postgres://plimail:plimail@127.0.0.1:5433/plimail',
  users: ['u1', 'u2', 'u3', 'u4', 'u5'],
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

export type LabUser = (typeof lab.users)[number];
