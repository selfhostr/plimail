import type { MessageRef } from '@plimail/contract';
import type { ImapFlow } from 'imapflow';
import { type FlagRefusal, type SetFlagsReport, setFlags } from './flags.ts';
import type { WithClient } from './types.ts';

/** What `setKeywords` did, per ref. `unsupported`: the folder cannot keep the keyword; nothing was stored. */
export type SetKeywordsReport = Omit<SetFlagsReport, 'skipped'> & { unsupported: MessageRef[] };

export type { FlagRefusal };

/**
 * Whether the selected mailbox keeps these keywords across sessions: its PERMANENTFLAGS holds `\*` (any
 * keyword may be created) or names every one of them. A server that sent no PERMANENTFLAGS at all is treated
 * as not keeping them: a keyword it silently dropped would look stored and then vanish, which is worse than
 * refusing the label.
 */
export function keepsKeywords(client: ImapFlow, keywords: readonly string[]): boolean {
  const mailbox = client.mailbox;
  const permanent = mailbox ? (mailbox as { permanentFlags?: Set<string> }).permanentFlags : undefined;
  if (!permanent) return false;
  if (permanent.has('\\*')) return true;
  const named = new Set([...permanent].map((f) => f.toLowerCase()));
  return keywords.every((k) => named.has(k.toLowerCase()));
}

/**
 * Adds or removes IMAP keywords (`$label`-style flags) on the refs, with the checks of `setFlags` (UIDVALIDITY,
 * then Message-ID). A folder whose PERMANENTFLAGS cannot hold the keywords is reported in `unsupported` and
 * left untouched, so the caller can say the server does not accept labels there.
 */
export async function setKeywords(
  withClient: WithClient,
  refs: readonly MessageRef[],
  keywords: readonly string[],
  mode: 'add' | 'remove',
): Promise<SetKeywordsReport> {
  const { skipped, ...report } = await setFlags(withClient, refs, keywords, mode, {
    accepts: (client) => keepsKeywords(client, keywords),
  });
  return { ...report, unsupported: skipped };
}
