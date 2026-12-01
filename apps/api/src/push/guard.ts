/** The line `apps/api` logs at boot while Web Push is off; `deploy/shadow` greps for it. */
export const PUSH_DISABLED_BOOT_LINE = 'PUSH_DISABLED: no Web Push notification is sent to any browser';

const on = (v: string | undefined) => {
  const t = v?.trim().toLowerCase();
  return t !== undefined && t !== '' && t !== '0' && t !== 'false';
};

/**
 * Whether sending Web Push is switched off. A push to a real browser is an external write, so the
 * shadow run (which reads real mailboxes) must never do it. Off when `PUSH_DISABLED` is set (fails
 * closed: any value but empty, `0` or `false`) or when `IMAP_READ_ONLY` is `1` or `true`.
 * Read from the environment at every call.
 */
export function pushDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (on(env.PUSH_DISABLED)) return true;
  const ro = env.IMAP_READ_ONLY;
  return ro === '1' || ro === 'true';
}
