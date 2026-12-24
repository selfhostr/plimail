// Read-model derivations: what the old sync wrote around the `messages` rows besides headers,
// flags, uid and modseq, so the frontend reads the same rows from the new engine.
//
// Gap list (old imapManager.js + migrations against sync/exec as merged):
//   done here, wired into sync/exec:
//   - thread_id: subject fallback for header-less replies (#468, #649 rules, 90 days, 200
//     candidates, aliases are "own"), rows earlier in the same batch counted as stored, Gmail's
//     X-GM-THRID, copies of one message kept together, and the merges a message reveals: rows
//     that waited for it, threads it links (threading.ts).
//   - sender_name / sender_email (distinct envelope Sender) and delivery_addresses
//     (Delivered-To & co.) (derive.ts).
//   - auto-contacts from new unread INBOX mail (contacts.ts).
//   done here, for the engine to schedule (needs IMAP, gated by profile `snippetIndex`):
//   - snippet + snippet_attempted_at: the background snippet indexer (snippets.ts). The old sync
//     fetched no body parts either (`fetchBody: false` everywhere), so this is the only source
//     besides an opened or prefetched body.
//   computed by PostgreSQL, nothing to do: normalized_subject, search_vector, thread_key are
//   GENERATED columns; no trigger touches messages. Migrations 0057/0068 were one-off repairs
//   of old data, the live rule they enforce is the subject fallback above.
//   not done, owned elsewhere or not a sync derivation:
//   - spam verdict, block list and inbox rules (the category is categories/, applied by sync/exec).
//   - forwarded_from_* / forwarded_via and the alias part of delivery_addresses (33Mail #475).
//   - body_html / body_text / attachments (body service, opened or prefetched).
//   - contacts collected on send (send_count, last_sent): the send path.

export { autoContactVCard, collectAutoContacts, type InboundSender, isContactWorthy } from './contacts.ts';
export { deliveryAddresses, distinctSender, MAX_DELIVERY_ADDRESSES } from './derive.ts';
export { folderCounts } from './folderCounts.ts';
export { backfillSenders, hasSenderBacklog, SENDER_BACKFILL_DAYS } from './senderBackfill.ts';
export {
  hasSnippetBacklog,
  indexSnippets,
  readSnippet,
  SNIPPET_BATCH_SIZE,
  SNIPPET_MAX_BATCHES_PER_RUN,
  type SnippetDeps,
  type SnippetRunOptions,
  type SnippetRunResult,
} from './snippets.ts';
export {
  accountLookups,
  applyThreadMerges,
  assignThreadIds,
  canonicalMessageId,
  normalizeSubject,
  ownAddresses,
  planThreads,
  storedNormalizedSubject,
  type ThreadInput,
  type ThreadLookups,
  type ThreadMerge,
  type ThreadPlan,
  threadCandidates,
} from './threading.ts';
