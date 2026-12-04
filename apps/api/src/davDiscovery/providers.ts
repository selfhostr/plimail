// Known providers whose CalDAV and CardDAV servers are not on the mail domain and are not announced by
// RFC 6764 records. A provider matches when the address's domain, or the IMAP host, is one of its names.
// Kept small on purpose: only entries checked against the provider's own help pages. A provider whose
// servers refuse a password (Google without an app password) is still listed: the probe then answers
// `authFailed`, which tells the user why nothing was found.
//
// | Provider    | Mail domains / IMAP host                       | CalDAV                                      | CardDAV                                    |
// | ----------- | ---------------------------------------------- | ------------------------------------------- | ------------------------------------------ |
// | iCloud      | icloud.com, me.com, mac.com / imap.mail.me.com | https://caldav.icloud.com/                  | https://contacts.icloud.com/               |
// | Fastmail    | fastmail.com, fastmail.fm / imap.fastmail.com  | https://caldav.fastmail.com/                | https://carddav.fastmail.com/              |
// | Infomaniak  | ik.me, ikmail.com, etik.com / mail.infomaniak.com | https://sync.infomaniak.com/             | https://sync.infomaniak.com/               |
// | mailbox.org | mailbox.org / imap.mailbox.org                 | https://dav.mailbox.org/                    | https://dav.mailbox.org/                   |
// | Posteo      | posteo.de, posteo.net / posteo.de              | https://posteo.de:8443/                     | https://posteo.de:8443/                    |
// | Yahoo       | yahoo.com / imap.mail.yahoo.com                | https://caldav.calendar.yahoo.com/          | https://carddav.address.yahoo.com/         |
// | Google      | gmail.com, googlemail.com / imap.gmail.com     | https://apidata.googleusercontent.com/caldav/v2/ | https://www.googleapis.com/.well-known/carddav |
//
// Self-hosted suites are found by path on the mail hosts instead (DAV_PATHS): Nextcloud and ownCloud
// (`/remote.php/dav/`), SOGo (`/SOGo/dav/`), Zimbra (`/dav/`). They also serve RFC 6764 well-known URLs.

export type DavProvider = {
  name: string;
  domains: readonly string[];
  imapHosts: readonly string[];
  caldav: string | null;
  carddav: string | null;
};

export const DAV_PROVIDERS: readonly DavProvider[] = [
  {
    name: 'icloud',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    imapHosts: ['imap.mail.me.com'],
    caldav: 'https://caldav.icloud.com/',
    carddav: 'https://contacts.icloud.com/',
  },
  {
    name: 'fastmail',
    domains: ['fastmail.com', 'fastmail.fm'],
    imapHosts: ['imap.fastmail.com'],
    caldav: 'https://caldav.fastmail.com/',
    carddav: 'https://carddav.fastmail.com/',
  },
  {
    name: 'infomaniak',
    domains: ['ik.me', 'ikmail.com', 'etik.com'],
    imapHosts: ['mail.infomaniak.com'],
    caldav: 'https://sync.infomaniak.com/',
    carddav: 'https://sync.infomaniak.com/',
  },
  {
    name: 'mailbox.org',
    domains: ['mailbox.org'],
    imapHosts: ['imap.mailbox.org'],
    caldav: 'https://dav.mailbox.org/',
    carddav: 'https://dav.mailbox.org/',
  },
  {
    name: 'posteo',
    domains: ['posteo.de', 'posteo.net'],
    imapHosts: ['posteo.de'],
    caldav: 'https://posteo.de:8443/',
    carddav: 'https://posteo.de:8443/',
  },
  {
    name: 'yahoo',
    domains: ['yahoo.com'],
    imapHosts: ['imap.mail.yahoo.com'],
    caldav: 'https://caldav.calendar.yahoo.com/',
    carddav: 'https://carddav.address.yahoo.com/',
  },
  {
    name: 'google',
    domains: ['gmail.com', 'googlemail.com'],
    imapHosts: ['imap.gmail.com'],
    caldav: 'https://apidata.googleusercontent.com/caldav/v2/',
    carddav: 'https://www.googleapis.com/.well-known/carddav',
  },
];

/** Paths self-hosted suites serve DAV under, tried on the mail domain and the IMAP host. */
export const DAV_PATHS: readonly string[] = ['/remote.php/dav/', '/SOGo/dav/', '/dav/'];

/** The providers a mail domain or an IMAP host belongs to (lowercase ASCII names, no trailing dot). */
export function providersFor(mailDomain: string, imapHost: string | null): DavProvider[] {
  return DAV_PROVIDERS.filter(
    (p) => p.domains.includes(mailDomain) || (imapHost !== null && p.imapHosts.includes(imapHost)),
  );
}
