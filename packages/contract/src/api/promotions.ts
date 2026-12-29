import { z } from 'zod';
import { ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/promotions.md';

/** `trial` notes what would be filed and moves nothing. */
export const PromotionsMode = z.enum(['off', 'trial', 'on']);
export const PromotionsUnavailableReason = z.enum(['gmail', 'jmap', 'read_only']);
export const PromotionSenderPlace = z.enum(['inbox', 'promotions']);

export const PromotionsAccountState = z.object({
  accountId: z.string(),
  mode: PromotionsMode,
  /** False: the setting is not offered, `reason` says why. */
  available: z.boolean(),
  reason: PromotionsUnavailableReason.nullable(),
  /**
   * Path of the folder on the server; null while there is none. With a `mode` other than `on` it may be one the mail
   * provider sorts into (`unread` and `total` are its own).
   */
  folder: z.string().nullable(),
  /** On, but the folder is gone or left out of the sync: nothing is filed until it is turned on again. */
  folderMissing: z.boolean(),
  unread: z.int().min(0),
  total: z.int().min(0),
  /** Mails Plimail filed that are still in the folder: what `promotions.putBack` would put back. */
  filed: z.int().min(0),
  /** Mails trial mode noted that are still in the inbox. */
  trial: z.int().min(0),
});

/** Every enabled account; `unread` and `total` are of the « Promotions » entry that joins those of the unified inbox. */
export const PromotionsState = z.object({
  accounts: z.array(PromotionsAccountState),
  unread: z.int().min(0),
  total: z.int().min(0),
});

export const PromotionsModeBody = z.object({ mode: PromotionsMode });
export const PromotionsModeResult = z.object({ account: PromotionsAccountState });

export const PromotionPreview = z.object({
  id: z.string(),
  subject: z.string(),
  from_name: z.string(),
  from_email: z.string(),
  date: z.string().nullable(),
});

export const PromotionsRecent = z.object({
  days: z.int(),
  /** All of them; `messages` holds the 100 newest. */
  count: z.int().min(0),
  messages: z.array(
    PromotionPreview.extend({
      /** Its sender always goes there, its subject says so, or a mailing campaign with a shop word. */
      reason: z.enum(['sender', 'subject', 'campaign']),
    }),
  ),
});

export const PromotionsTrial = z.object({
  /** When trial mode was turned on; null when it is not. */
  since: z.string().nullable(),
  count: z.int().min(0),
  messages: z.array(PromotionPreview),
});

/** `kept`: looked at closely and left in the inbox. Ask again while `remaining` > 0 and `moved + kept` > 0. */
export const PromotionsFileRecentResult = z.object({
  moved: z.int().min(0),
  kept: z.int().min(0),
  remaining: z.int().min(0),
});

/** Ask again while `remaining` > 0 and `moved` > 0. */
export const PromotionsPutBackResult = z.object({
  moved: z.int().min(0),
  failed: z.int().min(0),
  remaining: z.int().min(0),
});

export const PromotionCorrection = z.object({
  /** The message, same id; null when the server did not say where it went: the list brings it under a new id. */
  id: z.string().nullable(),
  folder: z.string(),
  /** Whether the mail moved. Pass it as `refile` to undo. */
  moved: z.boolean(),
  /** Where the sender's mail goes from now on (`place` null: judged like any other); null without an address. */
  sender: z.object({ address: z.string(), place: PromotionSenderPlace.nullable() }).nullable(),
});

export const UndoNotPromotionBody = z.object({ refile: z.boolean() });

export const PromotionSender = z.object({
  address: z.string(),
  place: PromotionSenderPlace,
  updatedAt: z.string(),
});

/** Why nothing was done. `no_move`: the mail server lacks the command that moves mail whole. */
export const PromotionsRefusal = ErrorBody.extend({
  code: z.enum(['gmail', 'jmap', 'read_only', 'no_move', 'off', 'no_folder', 'not_filed', 'unreachable']),
});

const AccountParams = z.object({ accountId: z.uuid() });
const MessageParams = z.object({ id: z.uuid() });
const READ = { 400: ErrorBody, 401: ErrorBody, 404: ErrorBody };
const WRITE = { ...READ, 409: PromotionsRefusal, 429: ErrorBody, 502: PromotionsRefusal };

export const promotionsRoutes = defineRoutes([
  {
    id: 'promotions.state',
    method: 'GET',
    path: '/api/promotions',
    auth: 'session',
    responses: { 200: PromotionsState, 401: ErrorBody },
    spec: `${SPEC}#promotionsstate`,
  },
  {
    id: 'promotions.setMode',
    method: 'PUT',
    path: '/api/promotions/accounts/:accountId',
    auth: 'session',
    params: AccountParams,
    body: PromotionsModeBody,
    responses: { 200: PromotionsModeResult, ...WRITE },
    spec: `${SPEC}#promotionssetmode`,
  },
  {
    id: 'promotions.recent',
    method: 'GET',
    path: '/api/promotions/accounts/:accountId/recent',
    auth: 'session',
    params: AccountParams,
    responses: { 200: PromotionsRecent, ...READ, 429: ErrorBody },
    spec: `${SPEC}#promotionsrecent`,
  },
  {
    id: 'promotions.fileRecent',
    method: 'POST',
    path: '/api/promotions/accounts/:accountId/recent',
    auth: 'session',
    params: AccountParams,
    responses: { 200: PromotionsFileRecentResult, ...WRITE },
    spec: `${SPEC}#promotionsfilerecent`,
  },
  {
    id: 'promotions.trial',
    method: 'GET',
    path: '/api/promotions/accounts/:accountId/trial',
    auth: 'session',
    params: AccountParams,
    responses: { 200: PromotionsTrial, ...READ },
    spec: `${SPEC}#promotionstrial`,
  },
  {
    id: 'promotions.putBack',
    method: 'POST',
    path: '/api/promotions/accounts/:accountId/put-back',
    auth: 'session',
    params: AccountParams,
    responses: { 200: PromotionsPutBackResult, ...WRITE },
    spec: `${SPEC}#promotionsputback`,
  },
  {
    id: 'promotions.notPromotion',
    method: 'POST',
    path: '/api/promotions/messages/:id/not-promotion',
    auth: 'session',
    params: MessageParams,
    responses: { 200: PromotionCorrection, ...WRITE },
    spec: `${SPEC}#promotionsnotpromotion`,
  },
  {
    id: 'promotions.undoNotPromotion',
    method: 'POST',
    path: '/api/promotions/messages/:id/not-promotion/undo',
    auth: 'session',
    params: MessageParams,
    body: UndoNotPromotionBody,
    responses: { 200: PromotionCorrection, ...WRITE },
    spec: `${SPEC}#promotionsundonotpromotion`,
  },
  {
    id: 'promotions.senders',
    method: 'GET',
    path: '/api/promotions/senders',
    auth: 'session',
    responses: { 200: z.object({ senders: z.array(PromotionSender) }), 401: ErrorBody },
    spec: `${SPEC}#promotionssenders`,
  },
  {
    id: 'promotions.forgetSender',
    method: 'DELETE',
    path: '/api/promotions/senders/:address',
    auth: 'session',
    params: z.object({ address: z.string().min(1).max(320) }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#promotionsforgetsender`,
  },
]);
