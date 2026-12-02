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
import { envFlag } from '../config.ts';
import type { AppDeps } from '../env.ts';
import { UserLimiter } from '../mail/imageProxy.ts';
import { catchUpInvites, createInviteRecorder, type NewMessagesHook } from './inviteRecorder.ts';

/**
 * Calendar account syncs running at once in the process, the scheduler's and the routes' together. Each
 * one buffers server answers (up to the caps of @plimail/calendar) per calendar: without a bound, many
 * accounts due at once or many first syncs would hold a lot of memory. The others wait their turn.
 */
export const MAX_PARALLEL_CALENDAR_SYNCS = 2;

export class CalendarRuntime {
  readonly client: CaldavClient;
  readonly sync: CaldavSync;
  readonly invites: CalendarInvites;
  readonly mailInvites: MailInvites;
  readonly #background = new Set<Promise<unknown>>();
  readonly #deps: AppDeps;

  constructor(deps: AppDeps) {
    this.#deps = deps;
    const { db, log, calendar: services } = deps;
    this.client = new CaldavClient(services.transport);
    // One key for the whole process: MAX_PARALLEL_CALENDAR_SYNCS runs at once, whoever started them.
    const slots = new UserLimiter(MAX_PARALLEL_CALENDAR_SYNCS);
    this.sync = new CaldavSync({
      gate: (task) => slots.run('calendar-sync', task),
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

  /** The hook for the engine to call after it wrote new message rows (records `text/calendar` parts). */
  newMessagesHook(): NewMessagesHook {
    return createInviteRecorder({ mailInvites: this.mailInvites, log: this.#deps.log });
  }

  /**
   * Records the invitations of recent mail the hook never saw, once shortly after start. Off when
   * `INVITE_CATCHUP` is `0` or `false`. Returns a function that cancels the pending run.
   */
  startInviteCatchUp(opts: { delayMs?: number; days?: number; maxProbes?: number } = {}): () => void {
    if (!envFlag(process.env.INVITE_CATCHUP, 'defaultOn')) return () => {};
    const deps = this.#deps;
    const timer = setTimeout(() => {
      this.background(
        catchUpInvites(
          { db: deps.db, engine: deps.engine, mailInvites: this.mailInvites, log: deps.log },
          { days: opts.days, maxProbes: opts.maxProbes },
        ),
        deps.log,
        'invitation catch-up',
      );
    }, opts.delayMs ?? 30_000);
    timer.unref();
    return () => clearTimeout(timer);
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
