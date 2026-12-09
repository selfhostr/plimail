// The automatic junk filter: settings, what it learned, its journal, and whether it moved a message.
// Behaviour: specs/api/junk-filter.md. The filter itself is the engine's (packages/imap/src/antispam).
import { z } from 'zod';
import { ErrorBody, queryInt } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/junk-filter.md';

/** Lowest and highest threshold a user may choose: below 0.7 the filter would act on guesses. */
export const JUNK_THRESHOLD_MIN = 0.7;
export const JUNK_THRESHOLD_MAX = 0.99;

const Threshold = z.number().min(JUNK_THRESHOLD_MIN).max(JUNK_THRESHOLD_MAX);
const IsoDateTime = z.iso.datetime();

export const JunkFilterModel = z.object({
  /** Examples the filter learned from, of each kind (marks and folder examples). */
  spamExamples: z.int().min(0),
  hamExamples: z.int().min(0),
  /** Examples of each kind needed before the learned part is used; below it only fixed heuristics speak. */
  minExamples: z.int().min(1),
  /** Both kinds have `minExamples` or more. */
  learned: z.boolean(),
  lastLearnedAt: IsoDateTime.nullable(),
});

export const JunkFilterSettings = z.object({
  enabled: z.boolean(),
  /** New mail scored at or above this probability of junk moves to the Junk folder. */
  threshold: Threshold,
  model: JunkFilterModel,
});

export const UpdateJunkFilterSettingsBody = z
  .object({ enabled: z.boolean().optional(), threshold: Threshold.optional() })
  .strict();

export const JunkFilterLearned = z.object({
  /** Examples added by this run (a message already learned, or marked by the user, is not counted). */
  added: z.object({ spam: z.int().min(0), ham: z.int().min(0) }),
  model: JunkFilterModel,
});

export const JunkFilterOutcome = z.enum(['moved', 'move_failed', 'read_only']);

export const JunkFilterLogEntry = z.object({
  id: z.string(),
  at: IsoDateTime,
  accountId: z.uuid(),
  /** The row when the filter acted; it may be gone since (moved again, deleted). */
  messageId: z.uuid().nullable(),
  fromEmail: z.string().nullable(),
  subject: z.string().nullable(),
  score: z.number().min(0).max(1),
  /** `moved`: to `folder`. `move_failed`: the server refused, the mail stayed in INBOX. `read_only`: IMAP_READ_ONLY. */
  outcome: JunkFilterOutcome,
  folder: z.string().nullable(),
  /** When the user marked it "not spam" after the move. */
  overturnedAt: IsoDateTime.nullable(),
});

export const JunkFilterLog = z.object({ entries: z.array(JunkFilterLogEntry) });

export const JunkFilterLogQuery = z.object({
  limit: queryInt(z.coerce.number().int().min(1).max(200)).optional(),
});

/** Whether the filter moved this message to Junk (and the user has not said "not spam" since). */
export const JunkFilterVerdict = z.object({
  autoJunk: z.object({ score: z.number().min(0).max(1), at: IsoDateTime }).nullable(),
});

const LooseId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export const junkFilterRoutes = defineRoutes([
  {
    id: 'junkFilter.getSettings',
    method: 'GET',
    path: '/api/junk-filter/settings',
    auth: 'session',
    responses: { 200: JunkFilterSettings, 401: ErrorBody },
    spec: `${SPEC}#junkfiltergetsettings`,
  },
  {
    id: 'junkFilter.updateSettings',
    method: 'PUT',
    path: '/api/junk-filter/settings',
    auth: 'session',
    body: UpdateJunkFilterSettingsBody,
    responses: { 200: JunkFilterSettings, 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#junkfilterupdatesettings`,
  },
  {
    id: 'junkFilter.learnFromFolders',
    method: 'POST',
    path: '/api/junk-filter/learn',
    auth: 'session',
    responses: { 200: JunkFilterLearned, 401: ErrorBody, 409: ErrorBody },
    spec: `${SPEC}#junkfilterlearnfromfolders`,
  },
  {
    id: 'junkFilter.forget',
    method: 'DELETE',
    path: '/api/junk-filter/model',
    auth: 'session',
    responses: { 200: JunkFilterSettings, 401: ErrorBody },
    spec: `${SPEC}#junkfilterforget`,
  },
  {
    id: 'junkFilter.log',
    method: 'GET',
    path: '/api/junk-filter/log',
    auth: 'session',
    query: JunkFilterLogQuery,
    responses: { 200: JunkFilterLog, 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#junkfilterlog`,
  },
  {
    id: 'junkFilter.messageVerdict',
    method: 'GET',
    path: '/api/junk-filter/messages/:id',
    auth: 'session',
    params: z.object({ id: LooseId }),
    responses: { 200: JunkFilterVerdict, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#junkfiltermessageverdict`,
  },
]);
