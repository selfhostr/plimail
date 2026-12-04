// Differences between the old and the new backend that are known and wanted. The G2 gate
// (docs/PLAN.md) passes when every difference of `pnpm diff:g2` matches one of these rules.
//
// Each rule says why, and stays as narrow as it can: a route (key `GET /api/accounts`, contract id
// `accounts.list`, or case title), and when possible the path, the kind and the values. A rule that
// explains nothing any more is listed at the end of the report: remove it.
//
// Kinds: status, content-type, missing-call, extra-call, missing-key, extra-key, null-vs-absent, type,
// value, length (src/types.ts). Paths: `response.accounts[].category`, `request.query.limit`,
// `frame.folders[].path`; `*` is one segment, `**` any number.
import { v11EmptyRoutes, WsNewMessagePreview } from '@plimail/contract';
import type { Rule } from './src/allowlist.ts';

const v11 = v11EmptyRoutes.map((r) => r.id);

const sieveNoStarttls =
  "the old backend always requires STARTTLS on ManageSieve and the lab's Dovecot offers none, so it answers `no_starttls`; the new one talks plain text to it because the lab's admin settings allow insecure TLS (specs/api/sieve.md, Which server)";

/**
 * The fields of the old backend's `new_messages` items that the frontend never reads (specs/ws.md#new_messages).
 * The ones it reads are the keys of `WsNewMessagePreview` and stay compared (a unit test checks both lists).
 */
export const droppedNewMessageFields = [
  'uid',
  'providerMsgid',
  'messageId',
  'senderName',
  'senderEmail',
  'forwardedFromName',
  'forwardedFromEmail',
  'forwardedVia',
  'to',
  'cc',
  'replyTo',
  'inReplyTo',
  'references',
  'parsedHeaders',
  'deliveryAddresses',
  'date',
  'snippet',
  'isRead',
  'isStarred',
  'hasAttachments',
  'flags',
  'isBulk',
  'reaction',
  'invite',
].filter((k) => !(k in WsNewMessagePreview.shape));

/** Folder counts as a backend lists them before its first STATUS of that folder. */
const countsRoutes = [
  'mail.listFolders*',
  'mail.unreadCounts*',
  'GET /api/accounts/:id/folders',
  'GET /api/mail/unread-counts',
];
const isNumber = (v: unknown) => typeof v === 'number';
const isCounter = (v: unknown) => typeof v === 'string' && /^[1-9]\d*$/.test(v);
const notYetCounted =
  'the old backend has not run STATUS on the folder yet (its monitor visits a few folders a minute after the account connects), the new engine counts every folder at connect (#119). Only this direction is explained: the new side not knowing a count the old one knows is still reported';

/** A CalDAV server that refused the connection, at any host and port. */
const CALDAV_REFUSED = /^Could not reach the CalDAV server: connect ECONNREFUSED \S+$/;

/** The old backend's HTML 404 page, as a content type or a body: the answer to a route it does not have. */
const oldHtml404 = (v: unknown) =>
  v === 'text/html' || (typeof v === 'string' && v.startsWith('<!DOCTYPE html>'));

/** New routes the contract run reaches on both backends (G2 run 10): the old one answers its 404. */
const newRoutesRun10 = [
  'sync.status*',
  'accounts.test*',
  'calendar.createCalendar*',
  'calendar.deleteCalendar*',
  'calendar.getMessageInvitation*',
  'calendar.addInvitation*',
];
const newRoutesRun10Reason =
  'new routes (specs/api/sync.md#syncstatus, specs/api/accounts.md#accountstest, specs/api/calendar.md#calendarcreatecalendar, #calendardeletecalendar, #calendargetmessageinvitation, #calendaraddinvitation): the old backend has none and answers its HTML 404 page; a case that needs an id the old side never made (the calendar it did not create) does not run there (status 0)';

/** The calls of the login page, which the journey leaves at once after logging out. */
/** New routes the contract run reaches on both backends since G2 run 11: the old one answers its 404. */
const newRoutesRun11 = [
  'totp.recoveryCodesStatus*',
  'totp.recoveryCodes*',
  'calendar.dueReminders*',
  'calendar.getEventReminders*',
  'calendar.setEventReminders*',
  'calendar.listReminderDefaults*',
  'calendar.setReminderDefaults*',
  'accounts.setSyncedFolders*',
];
const newRoutesRun11Reason =
  'new routes (#283 TOTP recovery codes, specs/api/auth.md#totprecoverycodes; #374 and #375 event reminders and default reminders, specs/api/calendar.md; #260 synced folders, specs/api/accounts.md#accountssetsyncedfolders): the old backend has none and answers its HTML 404 page';

/** New routes the contract run reaches on both backends since G2 run 12: the old one answers its 404. */
const newRoutesRun12 = [
  'ai.getSettings*',
  'ai.updateSettings*',
  'ai.run*',
  'notifications.list*',
  'notifications.markRead*',
  'notifications.clear*',
  'accounts.updateNotificationFolders*',
];
const newRoutesRun12Reason =
  'new routes (#244 per-user AI settings and runs, specs/api/ai.md; #310 server notifications, specs/api/notifications.md; #275 notification folders, specs/api/accounts.md#accountsupdatenotificationfolders): the old backend has none and answers its HTML 404 page, also without a session where the new one answers 401';

/** New routes the contract run reaches on both backends since G2 run 13: the old one answers its 404. */
const newRoutesRun13 = [
  'calendar.listShares*',
  'calendar.addShare*',
  'calendar.updateShare*',
  'calendar.removeShare*',
  'calendar.createPublicLink*',
  'calendar.revokePublicLink*',
  'calendar.publicFeed*',
  'calendar.listSharedWithMe*',
  'calendar.answerShare*',
  'calendar.leaveShare*',
  'calendar.shareTargets*',
  'mailSend.uploadAttachment*',
  'mailSend.deleteAttachment*',
];
const newRoutesRun13Reason =
  'new routes (#409 calendar sharing, public ICS link and share targets, specs/api/calendar.md#calendarlistshares to #calendarsharetargets; #410 attachments uploaded once, specs/api/mail-send.md#mailsenduploadattachment, #mailsenddeleteattachment): the old backend has none and answers its HTML 404 page; a case that needs an id the old side never made (the share, the public token, the upload) does not run there (status 0)';

/** Native app push (specs/api/push.md), added after G2 run 13: the old one answers its 404. */
const newPushRoutes = ['push.config*', 'push.listDevices*', 'push.registerDevice*', 'push.unregisterDevice*'];
const newPushRoutesReason =
  'new routes (native app push, specs/api/push.md): the old backend has none and answers its HTML 404 page; the cases are legacySkip, so they do not run there (status 0)';

/** New routes the contract run reaches on both backends since G2 run 14: the old one answers its 404. */
const newRoutesRun14 = [
  'calendar.recurrenceSupport*',
  'calendar.getEventRecurrence*',
  'calendar.setEventRecurrence*',
  'mail.getAttachmentThumbnail*',
  'admin.createUser*',
  'admin.revokeUserSessions*',
];
const newRoutesRun14Reason =
  'new routes (#412 series recurrence rule and recurrence support, specs/api/calendar.md#calendarrecurrencesupport to #calendarseteventrecurrence; #427 image thumbnails, specs/api/mail-read.md#mailgetattachmentthumbnail; #413 admin user creation and session revocation, specs/api/admin.md#admincreateuser, #adminrevokeusersessions): the old backend has none and answers its HTML 404 page; a case that needs an id the old side never made does not run there (status 0)';

/** New routes the contract run reaches on both backends since G2 run 15: the old one answers its 404. */
const newRoutesRun15 = [
  'sync.changes*',
  'auth.deviceRefresh*',
  'auth.revokeDevice*',
  'accounts.sendVerification*',
  'accounts.confirmVerification*',
];
const newRoutesRun15Reason =
  'new routes (the mobile change feed, specs/api/sync.md#syncchanges; device token rotation and revocation, specs/api/auth.md#device-tokens; address verification of #443, specs/api/accounts.md#accountssendverification, #accountsconfirmverification): the old backend has none and answers its HTML 404 page, also without a session where the new one answers 401; a case that needs a device token the old side never issued does not run there (status 0)';

/**
 * The old frontend asks for the reply draft hints of the INBOX rows again whenever its list refreshes
 * (a WebSocket count or sync event), with the same ids. When the refresh lands before the first ask,
 * the two asks fall into one: one call fewer, and as calls pair by order, the next ones meet a call
 * of the step before (a list one row longer or shorter). In run 14 the id lists of both sides are the
 * same sequence once the repeated ask is set aside, and every hint is `{ exists: false }`.
 */
const replyDraftRefreshReason =
  'the old frontend asks for the reply draft hints again, with the same ids, on each list refresh pushed over the WebSocket; on the new side the refresh landed before the first ask and the two asks fell into one. One call fewer shifts the pairing of the next ones: a list one row longer or shorter, and the hint of that row (`{ exists: false }`) on one side only. A hint that says a draft exists, a list off by more than one row or a second missing call is still reported (G2 run 14)';
const replyDraftRefresh: Rule[] = [
  {
    route: 'POST /api/mail/reply-drafts/indicators',
    source: 'har',
    kind: 'missing-call',
    times: 1,
    reason: replyDraftRefreshReason,
  },
  {
    route: 'POST /api/mail/reply-drafts/indicators',
    source: 'har',
    path: 'request.ids',
    kind: 'length',
    pair: (l, n) => typeof l === 'number' && typeof n === 'number' && Math.abs(l - n) === 1,
    reason: replyDraftRefreshReason,
  },
  {
    route: 'POST /api/mail/reply-drafts/indicators',
    source: 'har',
    path: 'response.indicators.*',
    kind: ['missing-key', 'extra-key'],
    pair: (l, n) => JSON.stringify(l ?? n) === '{"exists":false}',
    reason: replyDraftRefreshReason,
  },
];

/** The minute budgets of #380 and #381, reached by a contract case after exactly the budget's calls. */
const overBudget = [
  'mail.unsubscribe [over the minute budget]',
  'accounts.reconnect [over the minute budget]',
];

const loginPageCalls = [
  'passkeys.status',
  'auth.registrationStatus',
  'oidc.providers',
  'passkeys.loginOptions',
];

export const explained: readonly Rule[] = [
  // ---- Scope of V1 (docs/PLAN.md) ------------------------------------------------------------
  {
    route: v11,
    reason:
      'V1.1-empty: AI categorization, PGP, contact groups, API tokens, integrations, OAuth answer empty (never 500); ai, secure messages, diagnostics are removed',
  },
  {
    route: 'rules.run',
    kind: 'status',
    new: 503,
    reason: 'rules run needs the rules engine of #87, not wired into main.ts yet (503 rules_unavailable)',
  },
  {
    route: 'WS receive rules_run_complete',
    kind: 'missing-call',
    reason: 'no rules run until the rules engine of #87 is wired (see rules.run)',
  },

  {
    route: ['admin.backupDownload*', 'admin.backupRestore*'],
    reason:
      'new backup format (specs/api/admin.md#backup-format): the download takes a one-time token from admin.backupPrepare, the restore a dry run then its planHash',
  },
  {
    route: 'admin.*OidcProvider*',
    reason: 'V1.1-empty: no SSO provider in V1, the admin OIDC routes answer `[]`, 400 or 404 (#71)',
  },
  {
    route: 'oidc.linkConfirm*',
    kind: 'status',
    new: 400,
    reason: 'V1 has no SSO: there is never a pending identity to link (specs/api/auth.md)',
  },
  {
    route: 'oidc.identities',
    path: ['response.reauth', 'response.oidc'],
    kind: 'missing-key',
    reason:
      'V1 has no SSO: `{ identities: [] }` without `reauth`/`oidc`, which the frontend reads with `?? null` (specs/api/auth.md)',
  },

  // ---- What the backend is --------------------------------------------------------------------
  {
    route: 'system.update',
    path: ['response.current', 'response.url'],
    kind: 'value',
    reason: 'another program: its own version and release page (specs/api/system.md#systemupdate)',
  },
  {
    route: 'system.update',
    path: ['response.latest', 'response.updateAvailable'],
    new: (v) => v === null || v === false,
    reason:
      'no release check has run on a throwaway stack: `latest` stays null (specs/api/system.md#systemupdate)',
  },

  {
    route: 'system.version*',
    path: ['response.version', 'response.sha'],
    kind: 'value',
    reason: 'another program: its own version and commit',
  },
  {
    route: 'system.health*',
    path: 'response.accounts',
    kind: 'extra-key',
    reason:
      'the new health check also lists each account (connected, IDLE running, mode): AGENTS.md asks that IDLE be asserted; extra keys do not bother the frontend',
  },
  {
    route: ['addressBooks.*', 'tasks.*'],
    reason:
      'new V1.1 routes (remote CardDAV address books, CalDAV tasks): the old backend has no CardDAV client and no tasks, and answers its HTML 404 page',
  },
  {
    route: 'rules.test*',
    reason:
      'a new route (the dry run of an inbox rule, #93): the old backend has none and answers its HTML 404 page',
  },
  {
    route: 'auth.getPreferences*',
    path: [
      'response.remoteImages',
      'response.blockRemoteImages',
      'response.undoSendDelay',
      'response.undoSend',
      'response.shortcutsEnabled',
      'response.replyDefault',
      'response.markReadBehavior',
      'response.markReadDelay',
    ],
    kind: 'extra-key',
    legacy: '(absent)',
    reason:
      'specs/api/auth.md#authgetpreferences: the new backend fills the effective value of these keys (the old defaults when unset) for the new frontend (#49); the old frontend reads the same defaults',
  },
  {
    route: 'auth.getRecoveryEmail*',
    path: 'response.pendingEmail',
    kind: ['null-vs-absent', 'extra-key'],
    legacy: '(absent)',
    reason:
      'specs/api/auth.md#authgetrecoveryemail: `pendingEmail` is new (#153), the address that waits for its confirmation link; the frontend does not read it',
  },
  {
    route: 'mail.listMessages*',
    path: 'response.nextCursor',
    kind: ['null-vs-absent', 'extra-key'],
    legacy: '(absent)',
    reason:
      'specs/api/mail-read.md#maillistmessages: `nextCursor` is new (#49), the keyset position of the next page for the new frontend; the old frontend pages with `offset` and does not read it',
  },
  {
    route: 'auth.recoveryEmailConfirmPage*',
    kind: 'status',
    legacy: 200,
    reason:
      'a new route (#153, the link mailed to a new recovery address): the old backend has none and serves its single-page app for any GET',
  },
  {
    route: 'auth.confirmRecoveryEmail*',
    kind: 'status',
    legacy: 404,
    reason:
      'a new route (#153, the confirmation of a new recovery address): the old backend has none and answers 404',
  },
  {
    route: 'mail.renderBody*',
    source: 'contract',
    kind: 'status',
    legacy: 404,
    reason:
      'a new route (#233, specs/api/mail-read.md#mailrenderbody: the body as a sandboxed page for the new frontend): the old backend has none and answers 404',
  },
  {
    route: 'mail.messageByMessageId*',
    source: 'contract',
    kind: 'status',
    legacy: 400,
    reason:
      'a new route (#232, specs/api/mail-read.md#mailmessagebymessageid): the old backend has none and takes `by-message-id` for the `:id` of `GET /api/mail/messages/:id`, which is not a UUID: 400 "Invalid message ID"',
  },
  {
    route: ['auth.sessions*', 'auth.revokeSession*', 'auth.revokeOtherSessions*', 'auth.events*'],
    source: 'contract',
    kind: 'status',
    legacy: 404,
    reason:
      'new routes (#261, specs/api/auth.md#authsessions, #authrevokesession, #authrevokeothersessions, #authevents: own sessions and own security log): the old backend has none and answers 404',
  },
  {
    route: ['auth.deviceLogin*', 'auth.listDevices*', 'auth.revokeDevice*'],
    source: 'contract',
    kind: 'status',
    legacy: 404,
    reason:
      'new routes (native apps, specs/api/auth.md#device-tokens): the old backend has none and answers 404',
  },
  {
    route: 'auth.revokeSession [unknown handle]',
    source: 'contract',
    path: ['content-type', 'response'],
    kind: ['content-type', 'type'],
    legacy: oldHtml404,
    reason:
      'a new route (#261, specs/api/auth.md#authrevokesession): the old backend has none and answers a DELETE it does not know with its HTML 404 page, the new one with `{ error }`',
  },
  {
    route: 'mail.getAttachment [text inline refused]',
    source: 'contract',
    kind: 'status',
    legacy: 200,
    new: 415,
    reason:
      'the inline preview is new (#262, specs/api/mail-read.md#mailgetattachment): the old backend ignores `inline=1` and serves the download, the new one previews only PDF and raster images and refuses a text file with 415',
  },
  // ---- G2 run 10: routes and checks added since run 9 ----------------------------------------------
  {
    route: newRoutesRun10,
    source: 'contract',
    kind: 'status',
    legacy: (v) => v === 404 || v === 0,
    reason: newRoutesRun10Reason,
  },
  {
    route: [...newRoutesRun10, 'mail.renderBody [unknown id]'],
    source: 'contract',
    path: ['content-type', 'response'],
    kind: ['content-type', 'type'],
    legacy: oldHtml404,
    reason: `${newRoutesRun10Reason}. The new one answers \`{ error }\` (mail.renderBody, #233, too)`,
  },
  {
    route: 'auth.revokeSession [another session]',
    source: 'contract',
    kind: 'status',
    legacy: 0,
    reason:
      'a new route (#261): the case first lists the sessions of a second sign-in, which the old backend does not have (404), so it does not run there',
  },
  {
    route: 'mail.messageByMessageId [empty]',
    source: 'contract',
    path: 'response.error',
    kind: 'value',
    legacy: 'Invalid message ID',
    reason:
      'a new route (#232): the old backend takes `by-message-id` for the `:id` of `GET /api/mail/messages/:id` and refuses it as "Invalid message ID"; the new one refuses the empty `messageId` with its own 400',
  },
  {
    route: 'mail.getAttachment [svg]',
    source: 'contract',
    path: 'content-type',
    kind: 'content-type',
    legacy: 'image/svg+xml',
    new: 'application/octet-stream',
    reason:
      "specs/api/mail-read.md#mailgetattachment: an active type (SVG included) is served as application/octet-stream so that no `<script src>` or `<link>` can load the sender's bytes; the frontend reads the type from the body's list",
  },
  {
    route: 'mail.getAttachment [svg inline refused]',
    source: 'contract',
    kind: 'status',
    legacy: 200,
    new: 415,
    reason:
      'the inline preview is new (#262, specs/api/mail-read.md#mailgetattachment): the old backend ignores `inline=1` and serves the download, the new one never previews SVG (415)',
  },
  {
    route: 'auth.patchPreferences [bad *]',
    source: 'contract',
    kind: 'status',
    legacy: 200,
    new: 400,
    reason:
      'specs/api/auth.md#authpatchpreferences: new keys of the new frontend (remoteImages, weekStart, calendarTimezone, undoSendDelay) are checked; the old backend does not know them and stores any value',
  },
  {
    route: 'auth.updateRecoveryEmail [wrong password]',
    source: 'contract',
    kind: 'status',
    legacy: 200,
    new: 403,
    reason:
      'specs/api/auth.md#authupdaterecoveryemail: a new recovery address needs a recent sign-in or the current password (#153), a wrong one is refused with 403 `wrong_password`; the old backend set any address at once',
  },
  {
    route: 'dav.putCard [not a vCard]',
    source: 'contract',
    kind: 'status',
    legacy: 204,
    new: 400,
    reason:
      'specs/api/contacts.md#carddavputcard (decision): a body without BEGIN:VCARD ... END:VCARD is refused with 400; the old backend stored anything verbatim',
  },
  {
    route: 'dav.getCard [stored]',
    source: 'contract',
    path: 'response',
    kind: 'value',
    legacy: 'this is not a vCard',
    new: (v) => typeof v === 'string' && v.startsWith('BEGIN:VCARD'),
    reason:
      'follows from dav.putCard [not a vCard] (above): the old backend stored the text over the card and serves it back, the new one refused it and still has the card',
  },
  {
    route: ['sieve.check [not a script]', 'sieve.saveScript [not a script]'],
    source: 'contract',
    kind: 'status',
    legacy: 502,
    new: 422,
    reason: `${sieveNoStarttls}: the old backend refuses with 502 before the server sees the script, the new one gets the server's own refusal of it (422 sieve_rejected, specs/api/sieve.md)`,
  },
  {
    route: 'calendar.replyInvitation [mail invitation]',
    source: 'contract',
    path: ['response.eventId', 'response.calendarId'],
    kind: 'missing-key',
    reason:
      'contract order: on the new backend calendar.addInvitation [mail invitation] (a new route) has already put the invitation into a calendar, so the reply answers that calendar copy and returns what calendar.replyEvent returns, without eventId and calendarId; the old backend has no add, the invitation is still known from mail only and the reply writes the event (specs/api/calendar.md#calendarreplyinvitation)',
  },
  {
    route: 'accounts.update',
    source: 'contract',
    path: 'response.last_sync',
    kind: 'type',
    legacy: '<date>',
    new: null,
    reason:
      'the case renames the empty u4 account a few milliseconds after the run created it: the old backend has stamped its first sync by then, the new engine stamps it when its first pass ends, about a second later (seen on the lab: null at 50 ms, set at 1 s). Only a date against null is explained',
  },

  {
    route: 'sieve.status',
    path: 'response.supported',
    kind: 'value',
    legacy: false,
    new: true,
    reason: sieveNoStarttls,
  },
  {
    route: 'sieve.status',
    path: 'response.reason',
    kind: 'missing-key',
    legacy: 'no_starttls',
    reason: sieveNoStarttls,
  },
  {
    route: 'sieve.status',
    path: [
      'response.implementation',
      'response.extensions',
      'response.scripts',
      'response.active',
      'response.otherActive',
      'response.placement',
      'response.canInclude',
      'response.plimail',
    ],
    kind: ['extra-key', 'null-vs-absent'],
    legacy: '(absent)',
    reason: `${sieveNoStarttls}: the status of a reachable server`,
  },
  {
    route: [
      'sieve.check',
      'sieve.getScript',
      'sieve.saveRules',
      'sieve.saveVacation',
      'sieve.saveScript',
      'sieve.setActive',
    ],
    kind: 'status',
    legacy: 502,
    new: 200,
    reason: `${sieveNoStarttls}: the old backend refuses with 502 what the new one does`,
  },

  {
    route: 'mail.listFolders*',
    path: [
      'response[].uid_validity',
      'response[].highest_modseq',
      'response[].updated_at',
      'response[].server_*',
      'response[].status_*',
    ],
    kind: ['missing-key', 'null-vs-absent'],
    reason:
      "the folder row's other columns: the frontend does not read them and the new backend leaves them out (specs/api/mail-read.md#maillistfolders); `server_counts_at` and `status_attempt_revision` are still compared",
  },

  // ---- What the engine stores ------------------------------------------------------------------
  {
    route: '*',
    path: ['response.reply_to', 'response.messages[].reply_to'],
    kind: 'length',
    new: 0,
    reason:
      'no Reply-To header: the old backend copied IMAP ENVELOPE, where the server repeats From; the new engine stores []. The frontend replies to From when reply_to is empty (composeFromMessage.js), so the recipients are the same',
  },
  {
    route: ['mailSend.send', 'mailSend.send *'],
    path: 'request.to[]',
    kind: 'value',
    legacy: (v) => typeof v === 'string' && /^[^<>\s]+@[^<>\s]+$/.test(v),
    new: (v) => typeof v === 'string' && /^.+ <[^<>\s]+@[^<>\s]+>$/.test(v),
    reason:
      'follows from `reply_to: []` (above): the frontend replies to From, with its display name, where the old backend handed it the bare Reply-To address of ENVELOPE; same recipient',
  },
  {
    route: '*',
    path: ['response.messages[].snippet', 'response.snippet'],
    legacy: (v) => v === null || v === '',
    new: (v) => v === null || (typeof v === 'string' && v !== ''),
    reason:
      'the new engine prefetches the bodies of recent INBOX mail after a sync and fills their snippet, the others stay null; the old backend listed "" until a body was opened (the frontend shows nothing for null or "")',
  },
  {
    route: 'mail.getBody*',
    path: 'response.text',
    kind: 'value',
    legacy: (v) => typeof v === 'string' && v.includes('\r\n'),
    new: (v) => typeof v === 'string' && !v.includes('\r'),
    reason:
      'line ends: the new engine decodes text/plain with LF, the old backend kept the CRLF of the wire; the frontend renders both the same, and the render differential ignores them too',
  },

  {
    route: 'passkeys.registrationOptions*',
    path: 'response.options.user.id',
    kind: 'value',
    reason: 'a random WebAuthn user handle, different on every call',
  },
  {
    route: 'passkeys.registrationOptions*',
    path: ['response.options.pubKeyCredParams', 'response.options.pubKeyCredParams[].alg'],
    kind: ['length', 'value'],
    reason:
      'the WebAuthn library of the new backend offers one more algorithm (ML-DSA, -48) in its own order; the browser picks one it supports either way',
  },

  // ---- Test environment -------------------------------------------------------------------------
  {
    route: '*',
    path: ['response.uid', 'response.newUid', 'response.**.uid'],
    kind: 'value',
    reason:
      "UIDs are the IMAP server's: they follow the history of the lab mailbox (the journey empties its mailbox but cannot reset UIDNEXT, and the contract runs share u5 with every earlier run)",
  },
  {
    route: 'calendar.*',
    path: ['response.name', 'response[].name', 'response[].accountName'],
    kind: 'value',
    legacy: 'radicale',
    new: 'localhost',
    reason:
      "a CalDAV account is named after its server's host: the old backend reaches Radicale in Docker as `radicale`, the new one runs on the host and reaches it as `localhost`",
  },
  {
    route: ['calendar.addAccountFromMail*', 'calendar.addAccount [not CalDAV]'],
    path: 'response.error',
    kind: 'value',
    legacy: (v) => typeof v === 'string' && CALDAV_REFUSED.test(v),
    new: (v) =>
      typeof v === 'string' && (CALDAV_REFUSED.test(v) || v === 'Could not reach the CalDAV server'),
    reason:
      'the same refusal; the message ends with the address tried, which is the Docker gateway (an IP) for the old backend and the host name for the new one, on whatever port the lab gives the server. calendar.addAccount leaves out the socket reason, which would tell a user which ports of a public host are open',
  },
  {
    route: ['mailSend.send', 'mailSend.send *'],
    path: 'response.remainingMs',
    kind: 'value',
    legacy: (v) => typeof v === 'number' && v > 9000 && v <= 10000,
    new: (v) => typeof v === 'number' && v > 9000 && v <= 10000,
    reason: 'the undo window left when the answer was written: a millisecond more or less',
  },
  {
    route: ['mailSend.send', 'mailSend.send *'],
    path: 'request.quotedBody',
    kind: 'value',
    reason:
      "the frontend quotes the message's date, which is when the run appended it: the old recording and the replay ran at different times",
  },
  {
    route: 'mail.getHeaders*',
    path: 'response.headers',
    kind: 'value',
    reason:
      'each side reads its own copy of the seeded message, appended a few seconds apart: their Date headers differ',
  },
  {
    route: ['mail.listMessages*', 'search.messages*'],
    source: 'contract',
    path: 'response.messages[]',
    kind: ['missing-item', 'extra-item'],
    legacy: (v) => v === undefined || (typeof v === 'string' && !v.includes('<run>')),
    new: (v) => v === undefined || (typeof v === 'string' && !v.includes('<run>')),
    reason:
      "the edge of a page in the shared mailbox u5: messages of earlier runs carry one Date per run, and both backends break equal dates by a random row id, so the last rows of a page are other messages of the same earlier run. This run's messages are still compared",
  },
  {
    route: 'mailSend.getReplyDraft*',
    source: 'contract',
    kind: 'status',
    legacy: 503,
    new: 200,
    reason:
      'the old backend looks for the reply draft over a fresh IMAP connection and refuses with 503 ("Mail server is limiting connections for this account") while its own sync of the freshly seeded u5 holds the connections it allows itself per account (a timing of the old backend, seen on two fresh stacks out of two)',
  },
  {
    route: ['mail.listFolders*', 'mail.unreadCounts*'],
    path: [
      'response[].status_attempt_revision',
      'response.snapshots.*.revision',
      'response.snapshots.*.attemptRevision',
    ],
    kind: 'value',
    legacy: (v) => typeof v === 'string' && /^[1-9]\d*$/.test(v),
    new: (v) => typeof v === 'string' && /^[1-9]\d*$/.test(v),
    reason:
      'how many STATUS refreshes each backend has made of a folder it has observed: a counter that follows the pace of the run (shared u5, other runs before; in the journey the new engine also refreshes INBOX within a second of each change, #273). "0" (never observed) is still compared',
  },
  {
    route: 'rules.setSenderCategory*',
    path: 'response.updated',
    kind: 'value',
    reason:
      'how many messages of that sender each backend has listed in the shared mailbox u5 at that moment',
  },
  {
    route: 'admin.getAuthEvents*',
    path: 'response.events[].ip',
    kind: 'value',
    reason:
      'the old backend runs in Docker and sees the bridge gateway, the new one runs on the host and sees ::1',
  },

  {
    route: countsRoutes,
    path: [
      'response[].total_count',
      'response[].unread_count',
      'response.byAccount.*',
      'response.snapshots.*.totalCount',
    ],
    kind: 'type',
    legacy: null,
    new: isNumber,
    reason: notYetCounted,
  },
  {
    route: countsRoutes,
    path: ['response[].server_counts_at', 'response.snapshots.*.observedAt'],
    kind: 'type',
    legacy: null,
    new: '<date>',
    reason: notYetCounted,
  },
  {
    route: countsRoutes,
    path: [
      'response[].status_attempt_revision',
      'response.snapshots.*.revision',
      'response.snapshots.*.attemptRevision',
    ],
    kind: ['type', 'value'],
    legacy: (v) => v === null || v === '0',
    new: isCounter,
    reason: notYetCounted,
  },
  {
    route: countsRoutes,
    path: ['response[].counts_known', 'response.snapshots.*.known', 'response.complete'],
    kind: 'value',
    legacy: false,
    new: true,
    reason: notYetCounted,
  },
  {
    route: countsRoutes,
    path: ['response[].counts_stale', 'response.snapshots.*.stale'],
    kind: 'value',
    legacy: true,
    new: false,
    reason: notYetCounted,
  },

  // ---- Timing of the journey and of the shared mailbox (not the engine: G2 run 4, issue #49) ----
  {
    route: loginPageCalls,
    source: 'har',
    path: 'response',
    kind: ['missing-key', 'extra-key'],
    reason:
      'the login page shown after the logout fires these calls and the journey navigates away at once: the browser records the answer of a call cut there without its body, on one side or the other. A body on both sides is still compared',
  },
  {
    route: 'auth.logout',
    source: 'har',
    path: 'response',
    kind: ['missing-key', 'extra-key'],
    reason:
      'the logout answer is cut by the navigation to the login page it triggers: the browser records it without its body on one side or the other (both backends answer `{ ok: true, endSessionUrl: null }`, specs/api/auth.md#authlogout). G2 run 9',
  },
  ...['passkeys.status', 'auth.registrationStatus', 'oidc.providers'].map(
    (route): Rule => ({
      route,
      source: 'har',
      kind: ['missing-call', 'extra-call'],
      times: 1,
      reason:
        'the login page shown after the logout (above) may start once more while the navigation settles: the browser records one more call of that page, cut without its body, on one side only. Once per route (G2 runs 9 and 10)',
    }),
  ),
  {
    route: 'passkeys.loginOptions',
    source: 'har',
    kind: ['missing-call', 'extra-call'],
    times: 1,
    reason:
      'the passkey autofill request of the same login page (above): on the side where the navigation came first it was never sent. Once only',
  },
  {
    route: 'mail.unreadCounts',
    source: 'har',
    path: 'response.total',
    kind: 'value',
    legacy: 0,
    new: (v) => typeof v === 'number' && Number.isInteger(v) && v > 0,
    reason:
      'the first badge after the account is added: the new engine has already synced INBOX and counts its unread mail, the old one has not yet (0). The other direction, a count the new side lost, is still reported',
  },
  {
    route: 'mail.listMessages',
    source: 'har',
    path: 'response.messages[].is_read',
    kind: 'value',
    legacy: true,
    new: false,
    reason:
      'the list reload that follows `backfill_all_complete`: the new engine sends it before the journey opens the message, so its reload lists it unread, the old one reloads after the open. A message the new side shows read and the old one unread is still reported',
  },
  {
    route: 'mail.listFolders',
    source: 'har',
    path: ['response[].cached_total_count', 'response[].total_count'],
    kind: 'value',
    legacy: 0,
    new: 1,
    reason:
      'Sent after the journey sends its mail: the new backend lists the folders after its sync of Sent (one row cached), the old one before its own. Only 0 against 1 is explained',
  },
  {
    route: ['mail.unreadCounts', 'mail.listFolders'],
    source: 'har',
    path: [
      'response.total',
      'response.byAccount.*',
      'response.snapshots.*.totalCount',
      'response[].unread_count',
    ],
    kind: 'value',
    pair: (legacy, next) =>
      Number.isInteger(legacy) && Number.isInteger(next) && (next as number) === (legacy as number) - 1,
    reason:
      'the change the journey has just made (a read, a move, a delete): the new engine counts INBOX again within a second of it (#273), the old monitor at its next STATUS, so its badge still shows one more. A count higher on the new side, or lower by more than one, is still reported (G2 run 10)',
  },
  {
    route: 'mail.unreadCounts',
    source: 'har',
    kind: 'extra-call',
    times: 2,
    reason:
      'the frontend asks for the badge again on each count change pushed over the WebSocket: the new engine pushes the changes of #273 as they happen, which falls as one or two more calls inside the journey. Twice at most; a missing call is still reported (G2 run 10)',
  },
  {
    route: 'calendar.listInvitations',
    source: 'har',
    kind: 'extra-call',
    times: 1,
    reason:
      "the frontend asks for invitations again 15 s after a `sync_done`: the new backend's syncs end earlier, so one more of these falls inside the journey. Once only",
  },
  {
    route: 'calendar.listInvitations [auto]',
    source: 'contract',
    path: 'response.invitations[]',
    kind: 'extra-item',
    times: 1,
    reason:
      "the shared box u5: the old side seeds its invitation, then the new side seeds its own, and each backend lists both. The case can run before the old backend has synced the new side's invitation (1 run in 4), never the other way: the new one synced both before its seed wait ended. Once only; an invitation the new side lacks is still reported",
  },
  {
    route: 'accounts.reindex*',
    source: 'contract',
    path: 'response.alreadyRunning',
    kind: 'value',
    legacy: false,
    new: true,
    reason:
      'the new engine may still be on the first pass of the account the contract run just added (seen once in four runs): the reindex joins it. Only false against true is explained',
  },
  {
    route: 'accounts.reindex*',
    path: 'response.alreadyRunning',
    kind: 'value',
    legacy: true,
    new: false,
    reason:
      'the old backend may still be on its own first pass of the account the contract run just added (two runs out of two in G2 run 5, its sync is slower): its reindex joins that pass, the new engine has finished its own',
  },

  // ---- Engine choices -------------------------------------------------------------------------
  {
    route: 'WS receive new_messages',
    path: droppedNewMessageFields.flatMap((k) => [`frame.messages[].${k}`, `frame.alertMessages[].${k}`]),
    kind: 'missing-key',
    reason:
      'specs/ws.md#new_messages: an item is a preview (id, accountId, folder, subject, fromName, fromEmail), the only fields the frontend reads; the old backend sent the whole parsed message, every raw header included',
  },
  {
    route: 'WS receive exists_hint',
    kind: 'missing-call',
    reason:
      'specs/ws.md#exists_hint: the frontend ignores it and the new backend may stop sending it; the hub drops it (apps/api/src/ws/mapEvent.ts)',
  },
  {
    route: 'accounts.reconnect [wait]',
    path: 'response.connection',
    kind: 'value',
    legacy: 'connecting',
    new: 'connected',
    reason:
      'the case runs right after a background reconnect: the old backend answers "connecting" while that attempt is in flight, the new engine joins it and waits for its login (#132, specs/api/accounts.md#accountsreconnect allows both)',
  },

  // ---- G2 run 11 ------------------------------------------------------------------------------
  {
    route: newRoutesRun11,
    source: 'contract',
    kind: 'status',
    legacy: (v) => v === 404 || v === 0,
    reason: newRoutesRun11Reason,
  },
  {
    route: newRoutesRun11,
    source: 'contract',
    path: ['content-type', 'response'],
    kind: ['content-type', 'type'],
    legacy: oldHtml404,
    reason: `${newRoutesRun11Reason}. The new one answers \`{ error }\``,
  },
  {
    route: ['mail.listFolders*', 'GET /api/accounts/:id/folders'],
    path: 'response[].synced',
    kind: 'extra-key',
    new: (v) => typeof v === 'boolean',
    reason:
      'a new folder field (#260, specs/api/accounts.md#accountssetsyncedfolders): whether the engine syncs the folder; the old backend synced every folder and has no such key, the old frontend does not read it',
  },
  {
    route: 'search.messages [two-letter word]',
    source: 'contract',
    path: 'response.messages[]',
    kind: 'extra-item',
    reason:
      'specs/api/mail-read.md, Known differences, Search (#358): a free word is a substring of the folded text, where the old backend matched the body by full-text words, so `re` finds the invitation\'s "You are invited" on the new side only. Only an extra message is explained: one the new search misses is still reported',
  },

  // ---- G2 run 12 ------------------------------------------------------------------------------
  {
    route: newRoutesRun12,
    source: 'contract',
    kind: 'status',
    legacy: (v) => v === 404 || v === 0,
    reason: newRoutesRun12Reason,
  },
  {
    route: newRoutesRun12,
    source: 'contract',
    path: ['content-type', 'response'],
    kind: ['content-type', 'type'],
    legacy: oldHtml404,
    reason: `${newRoutesRun12Reason}. The new one answers \`{ error }\``,
  },
  {
    route: ['accounts.list*', 'accounts.create*', 'accounts.update*', 'POST /api/accounts'],
    path: ['response.notificationFolders', 'response[].notificationFolders'],
    kind: 'extra-key',
    new: (v) => Array.isArray(v) && v.every((f) => typeof f === 'string'),
    reason:
      'a new account field (#275, specs/api/accounts.md): the folders whose new mail sends a Web Push, `["INBOX"]` by default; the old backend pushed INBOX only and has no such key',
  },
  {
    route: overBudget,
    source: 'contract',
    kind: 'status',
    legacy: 404,
    new: 429,
    reason:
      'new per-user minute budgets (#381, specs/api/mail-actions.md#mailunsubscribe, specs/api/accounts.md#accountsreconnect): the case spends exactly the budget (20 calls, none a 429) with a fresh user, then calls once more; the old backend has no limit and answers 404 for the unknown id every time',
  },

  // ---- Errors ---------------------------------------------------------------------------------
  {
    route: '*',
    kind: 'status',
    legacy: 500,
    new: 400,
    reason:
      'bad input is a 400 in the new backend; the old one let it reach the database and answered 500. This includes a malformed JSON body: 400 `Invalid JSON body` where the old error handler answered 500 `Internal server error` (specs/api.md, Malformed JSON)',
  },
  // ---- Native app push ------------------------------------------------------------------------
  {
    route: newPushRoutes,
    source: 'contract',
    kind: 'status',
    legacy: (v) => v === 404 || v === 0,
    reason: newPushRoutesReason,
  },
  {
    route: newPushRoutes,
    source: 'contract',
    path: ['content-type', 'response'],
    kind: ['content-type', 'type'],
    legacy: oldHtml404,
    reason: `${newPushRoutesReason}. The new one answers JSON`,
  },
  // ---- G2 run 13 ------------------------------------------------------------------------------
  {
    route: newRoutesRun13,
    source: 'contract',
    kind: 'status',
    legacy: (v) => v === 404 || v === 0,
    reason: newRoutesRun13Reason,
  },
  {
    route: newRoutesRun13,
    source: 'contract',
    path: ['content-type', 'response'],
    kind: ['content-type', 'type'],
    legacy: oldHtml404,
    reason: `${newRoutesRun13Reason}. The new one answers \`{ error }\``,
  },
  {
    route: 'calendar.publicFeed [unknown token]',
    source: 'contract',
    kind: 'status',
    legacy: 401,
    new: 404,
    reason:
      'specs/api/calendar.md#calendarpublicfeed (#409): the public feed needs no session and answers 404 for a token it does not know; the old backend has no such route and, without a session, its auth middleware answers 401 before any 404',
  },
  // ---- G2 run 14 ------------------------------------------------------------------------------
  ...replyDraftRefresh,
  {
    route: newRoutesRun14,
    source: 'contract',
    kind: 'status',
    legacy: (v) => v === 404 || v === 0,
    reason: newRoutesRun14Reason,
  },
  {
    route: newRoutesRun14,
    source: 'contract',
    path: ['content-type', 'response'],
    kind: ['content-type', 'type'],
    legacy: oldHtml404,
    reason: `${newRoutesRun14Reason}. The new one answers \`{ error }\``,
  },
  // ---- G2 run 15 ------------------------------------------------------------------------------
  {
    route: newRoutesRun15,
    source: 'contract',
    kind: 'status',
    legacy: (v) => v === 404 || v === 0,
    reason: newRoutesRun15Reason,
  },
  {
    route: newRoutesRun15,
    source: 'contract',
    path: ['content-type', 'response'],
    kind: ['content-type', 'type'],
    legacy: oldHtml404,
    reason: `${newRoutesRun15Reason}. The new one answers \`{ error }\``,
  },
  {
    route: ['accounts.*', 'GET /api/accounts', 'POST /api/accounts', 'PUT /api/accounts/*'],
    source: ['har', 'contract'],
    path: ['response.verified', 'response[].verified'],
    kind: 'extra-key',
    legacy: '(absent)',
    new: (v) => typeof v === 'boolean',
    reason:
      'a new field (#443, specs/api/accounts.md, Address verification): `verified` of an account, false until its user proves they receive mail at the address; the old backend has no such field and its frontend does not read it',
  },
  {
    route: 'mail.getAttachment [range]',
    source: 'contract',
    kind: 'status',
    legacy: 200,
    new: 206,
    reason:
      'specs/api/mail-read.md#mailgetattachment (#427): the new backend honours a `Range` header with a 206 and the asked bytes (video and audio seeking, resumed downloads); the old one ignored it and sent the whole file with a 200',
  },
  {
    route: 'mail.getAttachment [range past the end]',
    source: 'contract',
    kind: 'status',
    legacy: 200,
    new: 416,
    reason:
      'specs/api/mail-read.md#mailgetattachment (#427): a range that starts past the end is a 416 with `Content-Range: bytes */<size>` (RFC 9110); the old backend ignored the header and sent the whole file with a 200',
  },
  {
    route: 'rules.reorder [empty body]',
    source: 'contract',
    path: 'response.error',
    kind: 'value',
    legacy: 'ids must be an array',
    new: 'ids must be an array of at most 1000 rule ids',
    reason:
      'specs/api/rules.md#rulesreorder (#422): the 400 names the new bound on the list (at most 1000 ids, a bound the old backend lacked); same status',
  },
];

// ---- Render differential (`pnpm diff:render`, src/render.ts) -------------------------------------
// Matched on the cases `<message> <part>` (`lab/latin1-body body:default`) and on paths under
// `response.`; the HTML is compared by its features (`response.html.text`, `.images`, `.unsafe`...).
// The G2 rules above apply too (`category` and `pgp` are filled and compared).
/** The SVG part of the render corpus's `cid-related` message, as the new backend lists it. */
const SVG_PART = { part: '4', filename: 'vector.svg', type: 'image/svg+xml', encoding: '7bit', size: 92 };
const svgListed =
  'specs/api/mail-read.md#mailgetbody: the SVG part is not embedded, so it stays in the attachments where the reader can still open it; the old backend embedded it (its script included) and left it out of the list';

/** `<img src=x onerror=...>` of html-trap: a relative reference, removed by the new sanitizer. */
const relativeImgDropped =
  'specs/api/mail-read.md#mailgetbody (Local references, #233): a relative `<img src=x>` would load from Plimail itself, so the new backend removes the reference (`x` names a Plimail path, no image either way); the old backend kept it';

export const renderExplained: readonly Rule[] = [
  // ---- Better on purpose ----------------------------------------------------------------------
  {
    route: '* listBefore',
    path: 'response.snippet',
    legacy: (v) => v === null || v === '',
    new: (v) => v === null || (typeof v === 'string' && v !== ''),
    reason:
      'list before any open: the new engine prefetches the bodies of recent INBOX mail after a sync and fills their snippet, the others stay null; the old backend listed "" (the frontend shows nothing for null or "")',
  },
  {
    route: ['lab/latin1-body *', 'lab/raw-8bit-header *'],
    path: ['response.subject', 'response.from_name'],
    kind: 'value',
    legacy: (v) => typeof v === 'string' && v.includes('�'),
    new: (v) => typeof v === 'string' && !v.includes('�'),
    reason:
      'INV-13: raw 8-bit header bytes are decoded (Latin-1 fallback) instead of becoming U+FFFD as in the old backend',
  },
  {
    route: ['unknown-charset *', '8bit-no-content-type-latin1 *', 'html-meta-charset *'],
    path: ['response.snippet', 'response.text', 'response.html.text'],
    kind: 'value',
    legacy: (v) => typeof v === 'string' && v.includes('�'),
    new: (v) => typeof v === 'string' && !v.includes('�'),
    reason:
      'INV-13: a body part with no charset, us-ascii or an unknown label is read as UTF-8 when its bytes are UTF-8, else as windows-1252 (Café, “Quoted” – €5); the old backend, like imapflow alone, read it as UTF-8 and showed U+FFFD',
  },
  {
    route: 'us-ascii-c1-8bit *',
    path: ['response.snippet', 'response.text'],
    kind: 'value',
    legacy: (v) => typeof v === 'string' && v.includes('\uFFFD'),
    new: (v) => typeof v === 'string' && v.includes('\u2019') && !/[\uFFFD\u0080-\u009F]/.test(v),
    reason:
      '#406 and INV-13: a text part labelled us-ascii that carries 8-bit windows-1252 bytes (0x92, 0x93...) is read as windows-1252 as WHATWG and browsers read that label (It\u2019s \u201cfine\u201d), in the list preview and the reader alike; the old backend showed U+FFFD. The same bytes labelled iso-8859-1 (iso-8859-1-c1-qp, iso-8859-1-c1-8bit) read the same on both sides',
  },
  {
    route: 'html-trap body:*',
    path: ['response.html.cssUrls[]', 'response.html.unsafe'],
    reason:
      'INV-20: the new sanitizer neutralizes `url(javascript:...)` inside <style> (rewritten to `invalid:`); the old one kept it',
  },
  {
    route: 'html-trap *',
    path: 'response.snippet',
    kind: 'value',
    legacy: (v) => typeof v === 'string' && v.includes('noscript'),
    reason:
      'the old snippet leaked the raw text of a <noscript> attribute (`">noscript`); the new one keeps visible text only',
  },
  {
    route: 'smime-encrypted *',
    path: 'response.snippet',
    new: null,
    reason:
      'an S/MIME encrypted message has no readable text: no snippet, where the old backend showed its base64',
  },

  {
    route: 'encoded-words-edge *',
    path: 'response.subject',
    kind: 'value',
    legacy: 'café crème and ��[jǺend',
    new: 'café crème and =?UTF-8?B?not base64!?= end',
    reason:
      'an encoded word whose base64 is invalid (`=?UTF-8?B?not base64!?=`) is kept as written, where the old backend decoded it into noise (mime/src/parse/headers.ts); wanted, agreed in issue #49',
  },
  {
    route: 'subject-missing-and-long *',
    path: 'response.subject',
    kind: 'value',
    pair: (legacy, next) =>
      typeof legacy === 'string' &&
      typeof next === 'string' &&
      legacy.length > 500 &&
      next.length === 500 &&
      legacy.startsWith(next),
    reason:
      'INV-14 (specs/invariants.md, #329): a header-derived field is cut to 500 characters, so this 1079 character subject is stored as its first 500; the old backend kept it whole',
  },
  {
    route: 'cjk-mixed *',
    path: ['response.snippet', 'response.html.text'],
    kind: 'value',
    legacy: (v) => v === '한국' || v === '日本',
    new: (v) => v === '日本 한국',
    reason:
      'multipart/mixed: the inline parts are concatenated in order (RFC 2046, postal-mime), the HTML part and the euc-kr text part here; the old backend kept the HTML alone for `html` and the last text part for `text` and the snippet. Wanted, agreed in issue #49',
  },
  {
    route: 'cjk-mixed body:*',
    path: 'response.text',
    kind: 'value',
    legacy: '한국',
    new: '日本\n\n한국',
    reason:
      'multipart/mixed: the inline text parts are concatenated (the HTML part converted to text, then the euc-kr part), where the old backend kept the last one only (RFC 2046). Wanted, agreed in issue #49',
  },
  {
    route: 'cjk-mixed body:*',
    path: 'response.html.tags.div',
    kind: 'extra-key',
    new: 1,
    reason:
      'follows from the concatenation of the inline parts (above): the euc-kr text part joins the HTML in one `<div>`',
  },

  {
    route: 'html-trap body:*',
    path: 'response.html.images',
    kind: 'length',
    legacy: 2,
    new: 0,
    reason: relativeImgDropped,
  },
  {
    route: 'html-trap body:*',
    path: 'response.html.attributes',
    kind: 'length',
    legacy: 6,
    new: 5,
    reason: relativeImgDropped,
  },
  {
    // The attribute names are compared by index: without `src`, the next name takes its place.
    route: 'html-trap body:*',
    path: 'response.html.attributes[]',
    kind: 'value',
    legacy: 'src',
    new: 'style',
    reason: relativeImgDropped,
  },
  {
    route: 'newsletter-trackers body:remoteImages',
    path: 'response.html.images[]',
    kind: 'value',
    legacy: (v) => typeof v === 'string' && v.startsWith('proxy://'),
    new: (v) => typeof v === 'string' && v.startsWith('proxy:https://'),
    reason:
      'specs/api/mail-read.md#mailgetbody (Local references, #233): a protocol-relative image (`//host/x`) is stored as https, so the proxy gets the https URL the frame would load; the old backend proxied it as written',
  },

  // ---- Same reader, different bytes ------------------------------------------------------------
  {
    route: '* body:default',
    path: 'response.html.images[]',
    kind: 'value',
    legacy: (v) => typeof v === 'string' && v.startsWith('data:image/svg+xml'),
    new: (v) => typeof v === 'string' && v.startsWith('data:image/svg+xml'),
    reason:
      'blocked remote image: both put a grey SVG placeholder; the new one sizes it from the <img> width/height, the old one is always 600x200 (the attributes size it on screen either way)',
  },
  {
    route: 'cid-related body:*',
    path: 'response.html.images[]',
    legacy: (v) => typeof v === 'string' && v.startsWith('data:image/svg+xml'),
    new: 'cid:vector@render.test',
    reason:
      'specs/api/mail-read.md#mailgetbody: non-raster inline parts (SVG included) are not embedded in the new backend and keep their cid: reference',
  },
  {
    route: 'cid-related body:*',
    path: 'response.attachments',
    kind: 'length',
    legacy: 1,
    new: 2,
    reason: svgListed,
  },
  {
    // The arrays are compared by index: the SVG comes first in the new list, before the PNG both list.
    route: 'cid-related body:*',
    path: 'response.attachments[].*',
    kind: 'value',
    new: (v) => Object.values(SVG_PART).includes(v as string | number),
    reason: svgListed,
  },
];
