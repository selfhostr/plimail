import { randomBytes } from 'node:crypto';
import { connect } from './imap.ts';

/** `prefix-pid-random`, lower case and safe as an IMAP user, a folder name or a database name part. */
export function uniqueName(prefix: string): string {
  return `${prefix}-${process.pid}-${randomBytes(4).toString('hex')}`.toLowerCase();
}

/** A mailbox that belongs to one test file and one run. */
export interface LabUser {
  readonly user: string;
  /** Empty the mailbox and delete its folders. Call it in `afterAll`. Never throws. */
  dispose(): Promise<void>;
}

/**
 * A user nobody else logs in as. Dovecot accepts any login with the lab password and creates the mailbox
 * on first use, so parallel runs, and parallel files, each get their own INBOX and folders and none of
 * them has to leave INBOX alone for the others' sake. Never use `u1`..`u5` in a test: those are for
 * working by hand (`pnpm lab:seed`).
 */
export function labUser(prefix: string): LabUser {
  const user = uniqueName(prefix);
  return {
    user,
    async dispose() {
      try {
        const client = await connect({ user });
        try {
          for (const box of (await client.list()).sort((a, b) => b.path.length - a.path.length)) {
            if (box.path === 'INBOX') continue;
            await client.mailboxDelete(box.path).catch(() => {});
          }
          const lock = await client.getMailboxLock('INBOX');
          try {
            await client.messageDelete('1:*', { uid: false });
          } catch {
            // empty
          } finally {
            lock.release();
          }
        } finally {
          await client.logout().catch(() => {});
        }
      } catch {
        // the lab is going away: nothing to clean
      }
    },
  };
}
