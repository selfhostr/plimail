// Test doubles for CalendarServices: no network, no SMTP, no IMAP. Each one records what it was asked.
import type { CaldavTransport, InviteMailer, InvitePartReader, ItipMail } from '@plimail/calendar';
import type { CalendarServices } from './services.ts';

export type SeenRequest = { method: string; url: string; headers: Record<string, string>; body: string };
export type DavHandler = (req: SeenRequest) => Response | Promise<Response>;

export type FakeCalendarServices = CalendarServices & {
  /** CalDAV requests, in order. */
  seen: SeenRequest[];
  /** What the CalDAV server answers; default 503 so a test that forgets to set it fails loudly. */
  dav: { handler: DavHandler; blockedHosts: string[] };
  /** iTIP mails handed to the mailer. */
  sent: ItipMail[];
  /** The mailer's behaviour: rejected recipients, or an error message to throw. */
  mail: { rejected: string[]; failWith: string | null };
  /** Part bytes by `<accountId>/<folder>/<uid>/<part>`. */
  partBytes: Map<string, Uint8Array>;
  /** Public fetches (Gravatar); default refuses so no test reaches the internet. */
  publicFetch: { handler: (url: string, init?: RequestInit) => Response | Promise<Response>; seen: string[] };
  privateHosts: { allowed: boolean };
};

export function fakeCalendarServices(): FakeCalendarServices {
  const seen: SeenRequest[] = [];
  const dav: FakeCalendarServices['dav'] = {
    handler: () => new Response('no fake CalDAV server configured', { status: 503 }),
    blockedHosts: [],
  };
  const transport: CaldavTransport = {
    async fetch(url, init) {
      const req: SeenRequest = {
        method: String(init.method),
        url,
        headers: { ...(init.headers as Record<string, string>) },
        body: typeof init.body === 'string' ? init.body : '',
      };
      seen.push(req);
      return dav.handler(req);
    },
    async validateHost(hostname) {
      return dav.blockedHosts.includes(hostname) ? `Host ${hostname} is not allowed` : null;
    },
  };
  const sent: ItipMail[] = [];
  const mail: FakeCalendarServices['mail'] = { rejected: [], failWith: null };
  const mailer: InviteMailer = {
    async sendItip(m) {
      if (mail.failWith) throw new Error(mail.failWith);
      sent.push(m);
      return { rejected: mail.rejected };
    },
  };
  const partBytes = new Map<string, Uint8Array>();
  const parts: InvitePartReader = {
    async fetchParts(ref, wanted) {
      const out = new Map<string, Uint8Array>();
      for (const { part } of wanted) {
        const bytes = partBytes.get(`${ref.accountId}/${ref.folder}/${ref.uid}/${part}`);
        if (bytes) out.set(part, bytes);
      }
      return out;
    },
  };
  const publicFetch: FakeCalendarServices['publicFetch'] = {
    handler: () => {
      throw new Error('fetchPublic called with no handler: tests never reach the internet');
    },
    seen: [],
  };
  const privateHosts = { allowed: false };
  return {
    encryptionKey: `${'0'.repeat(63)}1`,
    transport,
    mailer,
    parts,
    async fetchPublic(url, init) {
      publicFetch.seen.push(url);
      return publicFetch.handler(url, init);
    },
    allowPrivateHosts: async () => privateHosts.allowed,
    seen,
    dav,
    sent,
    mail,
    partBytes,
    publicFetch,
    privateHosts,
  };
}
