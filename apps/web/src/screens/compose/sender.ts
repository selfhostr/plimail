// Which address « De » starts with. In order: the account of the mail being answered, then the mailbox the user
// is in (writing from Hello's Réception sends from Hello), then the default sender of the preferences, then the
// first account. A draft or a message that comes back keeps the sender it had.
import type { Identity } from '../../accounts/identities.ts';

/** The account of the mailbox shown at `pathname` (`/mail/<account>/<folder>`); none in the unified views. */
export function boxOf(pathname: string): string | undefined {
  const m = /^\/mail\/([^/]+)\/[^/]+/.exec(pathname);
  // `/mail/label/<name>` is a label of every account, not a mailbox.
  if (!m?.[1] || m[1] === 'label') return undefined;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return undefined;
  }
}

export function pickSender(o: {
  identities: readonly Identity[];
  /** The identity the answered mail was addressed to (accounts/reply.ts). */
  reply?: string | undefined;
  /** The account of the mailbox the window was opened from. */
  box?: string | undefined;
  /** The `defaultSender` preference. */
  pref?: string | undefined;
}): string | undefined {
  const { identities, reply, box, pref } = o;
  const known = (v: string | undefined) => (v ? identities.find((i) => i.value === v) : undefined);
  const answered = known(reply);
  if (answered) return answered.value;
  const preferred = known(pref);
  if (box) {
    // The default sender, when it is an alias of that very mailbox, is still the better choice.
    if (preferred?.accountId === box) return preferred.value;
    const own = identities.find((i) => i.accountId === box && i.primary);
    if (own) return own.value;
  }
  return (preferred ?? identities[0])?.value;
}
