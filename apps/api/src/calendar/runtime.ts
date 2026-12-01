// The calendar machinery of one app: the CalDAV client, the sync, the invitation planner and the mail
// invitations reader, built once per AppDeps from the injected services. Tests get a fresh one per app.
import {
  CaldavClient,
  CaldavSync,
  CalendarInvites,
  kyselyInviteStore,
  kyselySyncStore,
  MailInvites,
} from '@plimail/calendar';
import { decrypt } from '@plimail/core';
import { SmtpDisabledError, smtpDisabled } from '@plimail/smtp';
import type { AppDeps } from '../env.ts';

export class CalendarRuntime {
  readonly client: CaldavClient;
  readonly sync: CaldavSync;
  readonly invites: CalendarInvites;
  readonly mailInvites: MailInvites;
  readonly #background = new Set<Promise<unknown>>();

  constructor(deps: AppDeps) {
    const { db, log, calendar: services } = deps;
    this.client = new CaldavClient(services.transport);
    this.sync = new CaldavSync({
      store: kyselySyncStore(db),
      client: this.client,
      decrypt: (secret) => {
        const plain = decrypt(secret, services.encryptionKey, log);
        if (plain === null) throw new Error('The stored password cannot be read: enter it again');
        return plain;
      },
      allowPrivateHosts: () => services.allowPrivateHosts(),
      log,
    });
    this.invites = new CalendarInvites({
      store: kyselyInviteStore(db),
      client: this.client,
      // Whatever mailer was injected, nothing is mailed while sending is off (SMTP_DISABLED).
      mailer: {
        sendItip: (mail) => {
          if (smtpDisabled()) return Promise.reject(new SmtpDisabledError());
          return services.mailer.sendItip(mail);
        },
      },
      log,
    });
    this.mailInvites = new MailInvites({ db, reader: services.parts, log });
  }

  /** Runs work that outlives the request (the first sync of a new account); failures are logged. */
  background(work: Promise<unknown>, log: AppDeps['log'], what: string): void {
    const tracked = work.catch((err: unknown) => log.warn({ err }, `calendar: ${what} failed`));
    this.#background.add(tracked);
    void tracked.finally(() => this.#background.delete(tracked));
  }

  /** Resolves when the background work started so far is done (tests). */
  async idle(): Promise<void> {
    while (this.#background.size) await Promise.all([...this.#background]);
  }
}

const runtimes = new WeakMap<AppDeps, CalendarRuntime>();

/** The runtime of an app, created on first use. `main.ts` calls it at start to begin the sync timer. */
export function calendarRuntime(deps: AppDeps): CalendarRuntime {
  let runtime = runtimes.get(deps);
  if (!runtime) {
    runtime = new CalendarRuntime(deps);
    runtimes.set(deps, runtime);
  }
  return runtime;
}
