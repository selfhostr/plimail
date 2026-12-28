import type { Exemption, WsExemption } from './coverage.ts';
import { baseline } from './coverage-baseline.ts';

/**
 * Pairs (route, success | status) the fixtures do not exercise, each with a reason. `pnpm test` fails on a gap
 * that is listed nowhere, and on an entry that no longer exempts anything (a fixture now covers it, or the
 * contract dropped the status): the list only ever shrinks. Rules:
 *
 * - `justified`: cannot or must not be provoked by the contract run; the reason says why.
 * - `baseline` (coverage-baseline.ts): a gap that is only not written yet. Remove its line when a fixture lands.
 *
 * 401 is not listed per route: the unauthenticated probe of the run covers it for every session route.
 */
const justified: readonly Exemption[] = [
  // The Promotions folder moves mail the other fixtures read.
  ...(['success', 400, 404, 409, 429, 502] as const).map(
    (want): Exemption => ({
      route: 'promotions.*',
      want,
      reason: 'files and puts back mail of the lab account: apps/api routes/promotions.test.ts covers it',
    }),
  ),
  // The sign-in with a code: past its input checks it asks Microsoft.
  ...(
    [
      ['oauth.deviceStart', ['success', 404, 409, 429, 502]],
      ['oauth.deviceCheck', ['success']],
      ['oauth.deviceCancel', ['success']],
    ] as const
  ).flatMap(([route, wants]) =>
    wants.map(
      (want): Exemption => ({
        route,
        want,
        reason:
          'would ask Microsoft for a code: apps/api routes/oauthDevice.test.ts covers it with a fake Microsoft',
      }),
    ),
  ),
  {
    route: 'chat.summarizeVoice',
    want: 'success',
    reason:
      'needs a transcribed note and the assistant on: the run has no speech-to-text service nor provider; apps/api routes/chatVoice.test.ts covers it with a fake provider',
  },
  {
    route: 'chat.summarizeVoice',
    want: 403,
    reason:
      'ai_disabled needs a transcribed note first (see success): apps/api routes/chatVoice.test.ts covers it',
  },
  // Voice rooms: the lab has no LiveKit server, so each route answers 404 (not set up) after its input checks.
  ...(
    [
      ['chat.rooms', ['success']],
      ['chat.createRoom', ['success', 403, 409]],
      ['chat.updateRoom', ['success', 403, 409]],
      ['chat.setRoomSettings', ['success']],
      ['chat.deleteRoom', ['success', 403]],
      ['chat.joinRoom', ['success', 403, 409, 429]],
      ['chat.roomPresence', ['success']],
      ['chat.muteRoomParticipant', ['success', 403]],
      ['chat.removeRoomParticipant', ['success', 403]],
    ] as const
  ).flatMap(([route, wants]) =>
    wants.map(
      (want): Exemption => ({
        route,
        want,
        reason:
          'needs LiveKit, which the lab does not run (the run answers 404 chat_rooms_unavailable): apps/api routes/chatRooms.test.ts covers it on a fake LiveKit server',
      }),
    ),
  ),
  // Chat bots: what only LiveKit, a flood or two long polls can provoke.
  ...(
    [
      ['botApi.joinVoice', ['success', 403, 409, 429, 502]],
      ['botApi.messages', [429]],
      ['botApi.sendMessage', [429]],
      ['botApi.editMessage', [429]],
      ['botApi.setVoiceStatus', [429]],
      ['botApi.me', [429]],
      ['botApi.setCommands', [429]],
      ['botApi.voice', [429]],
    ] as const
  ).flatMap(([route, wants]) =>
    wants.map(
      (want): Exemption => ({
        route,
        want,
        reason:
          'needs LiveKit (the lab runs none) or a per-minute limit of the bot, or two long polls at once: apps/api routes/chatBots.test.ts covers it',
      }),
    ),
  ),
  // The decorations are images the operator puts on the server: without them the lab answers 404 past its input checks.
  ...(
    [
      ['chat.decorationImage', ['success']],
      ['chat.decorationDirectory', ['success']],
      ['chat.wearDecoration', ['success', 409]],
    ] as const
  ).flatMap(([route, wants]) =>
    wants.map(
      (want): Exemption => ({
        route,
        want,
        reason:
          'needs the decoration images (PLIMAIL_DECORATIONS_DIR), which are not in the repository (the run answers 404 decorations_unavailable): apps/api routes/chatDecorations.test.ts covers it on small files',
      }),
    ),
  ),
  ...(
    [
      'chat.createTeam',
      'chat.updateTeam',
      'chat.createWebhook',
      'chat.openDirect',
      'chat.send',
      'chat.editMessage',
      'chat.deleteMessage',
      'chat.removePreview',
      'chat.addReaction',
      'chat.removeReaction',
      'chat.getAttachment',
    ] as const
  ).map(
    (route): Exemption => ({
      route,
      want: 429,
      reason:
        'a limit per person far above what the run does, which would spend it for its own user: apps/api routes/chatLimits.test.ts covers it',
    }),
  ),
  {
    route: 'chat.uploadAttachment',
    want: 503,
    reason: 'the memory for uploads taken for 8 s: apps/api routes/chatLimits.test.ts covers it',
  },
  {
    route: 'chat.uploadAttachment',
    want: 408,
    reason: 'a body that stops for 45 s: apps/api routes/chatLimits.test.ts covers it',
  },
  {
    route: 'chat.uploadAttachment',
    want: 409,
    reason:
      'a direct message whose other member left the org: the run removes members only after the chat routes (apps/api routes/chat.test.ts covers the same rule for chat.send)',
  },
  {
    route: 'chat.gifSearch',
    want: 'success',
    reason:
      'needs GIPHY_API_KEY and the Internet: apps/api routes/chatV2.test.ts covers it on a fake network',
  },
  {
    route: 'chat.gifMedia',
    want: 'success',
    reason:
      'fetches a GIF from Giphy or Tenor: the run has no Internet; apps/api routes/chatV2.test.ts covers it on a fake network',
  },
  ...(['success', 502] as const).map((want) => ({
    route: 'chat.previewImage',
    want,
    reason:
      'reads a page and its picture on the Internet: the run has none; apps/api routes/chatLinkPreviews.test.ts covers it on a fake network',
  })),
  {
    route: 'diagnostics.report',
    want: 429,
    reason:
      'six reports a minute per user: the run would spend the limit of its own admin (apps/api routes/diagnostics.test.ts covers it)',
  },
  {
    route: 'mailTransfer.import',
    want: 413,
    reason: 'a body over 35 MB: apps/api routes/mailTransfer.test.ts sends it, the contract run does not',
  },
  ...(['mailTransfer.check', 'mailTransfer.import'] as const).map((route) => ({
    route,
    want: 429,
    reason:
      '300 calls a minute, or a third batch while two run: covered by apps/api routes/mailTransfer.test.ts',
  })),
  {
    route: 'mailTransfer.export',
    want: 403,
    reason: 'a request a browser marks cross-site: apps/api routes/mailTransfer.test.ts sends it',
  },
  {
    route: 'mailTransfer.export',
    want: 429,
    reason:
      'a second export while one runs, or the hourly budget: covered by apps/api routes/mailTransfer.test.ts',
  },
  {
    route: 'mailTransfer.export',
    want: 502,
    reason:
      'the mail server failing the folder sync: the lab server answers, apps/api routes/mailTransfer.test.ts covers it',
  },
  {
    route: 'oauth.result',
    want: 423,
    reason:
      'a screen-locked session: the run never locks its own session (apps/api routes/oauth.test.ts covers it)',
  },
  {
    route: 'chat.send',
    want: 409,
    reason:
      'a direct message whose other member left the org: the run removes members only after the chat routes (apps/api routes/chat.test.ts covers it)',
  },
  {
    route: 'mail.muteThread',
    want: 409,
    reason:
      'needs 1000 muted threads, which would flood the run user preferences (apps/api routes/mailPinMute.test.ts covers it)',
  },
  {
    route: 'autoreply.update',
    want: 409,
    reason:
      "mode sieve with another active script that cannot include Plimail's: the lab's Dovecot has include, and the run must not take over the lab user's active script (apps/api unit tests cover it)",
  },
  {
    route: 'apiTokens.create',
    want: 409,
    reason:
      'the 20-token limit or a sign-in change during the creation: the run would fill the admin with tokens (apps/api routes/apiTokens.test.ts covers both)',
  },
  // OpenPGP keys: every write needs a key pair generated with OpenPGP.js, which the contract run does not carry.
  ...(['success', 400, 404, 409] as const).map(
    (want): Exemption => ({
      route: 'pgp.*',
      want,
      reason:
        'needs generated OpenPGP keys and a directory to ask: covered by apps/api/src/routes/pgp.test.ts and ownership.test.ts',
    }),
  ),
  ...(['success', 400, 409, 429] as const).map((want) => ({
    route: 'accounts.sendVerification',
    want,
    reason:
      'each of these sends a code, or needs one sent, through the system email: the contract run must not mail anyone (apps/api unit tests cover them)',
  })),
  ...(['success', 429] as const).map((want) => ({
    route: 'accounts.confirmVerification',
    want,
    reason: 'needs a code that was sent by mail: the run sends none (apps/api unit tests cover it)',
  })),
  ...(['success', 409] as const).map((want) => ({
    route: 'admin.verifyAllAddresses',
    want,
    reason:
      'mails a code to every account that is not verified (409: while such a run is going): the contract run must not mail anyone (apps/api routes/addressVerificationAuto.test.ts covers it)',
  })),
  // Statuses no healthy lab backend answers on demand.
  {
    route: '*',
    want: 500,
    reason: 'internal failure: nothing in the lab provokes it (the unit tests of apps/api do)',
  },
  {
    route: '*',
    want: 502,
    reason: 'upstream failure (IMAP, SMTP, CalDAV, CardDAV, ManageSieve): the lab servers answer',
  },
  { route: '*', want: 504, reason: 'upstream timeout: the lab servers answer at once' },
  {
    route: '*',
    want: 503,
    reason:
      'a dependency is down, off or read-only (search timeout, SMTP relay, read-only list or book): not switchable in the lab',
  },
  {
    route: '*',
    want: 429,
    reason:
      'rate limit: provoking it would lock the run out of its own session (the unit tests of apps/api do)',
  },
  {
    route: '*',
    want: 413,
    reason:
      'size limit: the unit tests of apps/api send the oversized body, the run does not upload megabytes',
  },
  {
    route: '*',
    want: 415,
    reason: 'media type refusals need a crafted upstream or upload; covered by the unit tests of apps/api',
  },

  // « Tester »: a real request to a provider, on the operator's account.
  {
    route: 'ai.testInstance',
    want: 'success',
    reason: 'would call a real AI provider: apps/api/src/routes/aiAdmin.test.ts has a fake one',
  },
  {
    route: 'chatAdmin.testTranscription',
    want: 'success',
    reason: 'would call a real AI provider: apps/api/src/routes/aiAdmin.test.ts has a fake one',
  },

  ...(['success', 400, 403, 404, 409] as const).map((want) => ({
    route: 'adminAccounts.*',
    want,
    reason:
      'the handlers the accounts, calendar, addressBooks and dav fixtures cover, run for another person: what differs is in apps/api/src/routes/adminAccounts.test.ts',
  })),
  // Backup: a real backup or restore of the lab instance would wipe the run's own data.
  {
    route: 'admin.backupConfirm',
    want: 'success',
    reason:
      'needs the admin password confirmed, then backs up or replaces the whole lab instance: the round trip is in apps/api/src/routes/adminBackup.test.ts',
  },
  {
    route: 'admin.backupCheck',
    want: 'success',
    reason:
      'needs the admin password confirmed, then backs up or replaces the whole lab instance: the round trip is in apps/api/src/routes/adminBackup.test.ts',
  },
  {
    route: 'admin.backupPrepare',
    want: 'success',
    reason:
      'needs the admin password confirmed, then backs up or replaces the whole lab instance: the round trip is in apps/api/src/routes/adminBackup.test.ts',
  },
  {
    route: 'admin.backupDownload',
    want: 'success',
    reason:
      'needs the admin password confirmed, then backs up or replaces the whole lab instance: the round trip is in apps/api/src/routes/adminBackup.test.ts',
  },
  {
    route: 'admin.backupRestore',
    want: 'success',
    reason:
      'needs the admin password confirmed, then backs up or replaces the whole lab instance: the round trip is in apps/api/src/routes/adminBackup.test.ts',
  },
  {
    route: 'admin.backupCheck',
    want: 409,
    reason: 'another backup job running at the same time: covered by apps/api/src/routes/adminBackup.test.ts',
  },
  {
    route: 'admin.backupPrepare',
    want: 409,
    reason: 'another backup job running at the same time: covered by apps/api/src/routes/adminBackup.test.ts',
  },
  {
    route: 'admin.backupRestore',
    want: 409,
    reason: 'another backup job running at the same time: covered by apps/api/src/routes/adminBackup.test.ts',
  },
  {
    route: 'admin.backupPrepare',
    want: 400,
    reason:
      'only reached after the admin confirmed their identity: covered by apps/api/src/routes/adminBackup.test.ts',
  },
  {
    route: 'admin.backupRestore',
    want: 400,
    reason:
      'only reached after the admin confirmed their identity: covered by apps/api/src/routes/adminBackup.test.ts',
  },

  {
    route: 'admin.backupRestore',
    want: 408,
    reason:
      'the admin confirmed, then an upload that sends nothing for 180 s (STALL_MS.download), longer than a case may last (apps/api routes/adminBackupChat.test.ts covers the stall itself)',
  },
  {
    route: 'search.messages',
    want: 409,
    reason:
      'a newer search of the same window must arrive while the older one still runs: a race unless the database is locked, which apps/api test/searchStops.pg.test.ts does',
  },
  {
    route: 'search.contacts',
    want: 409,
    reason:
      'the server stops this search only when its connection is closed, so no client is left to read the answer (apps/api test/searchStops.pg.test.ts covers the stop)',
  },

  // Success cases that need the outside world or a state the run cannot reach.
  {
    route: 'dav.discover',
    want: 'success',
    reason: 'probes the DAV servers of the address domain on the internet (HTTPS, DNS SRV)',
  },
  {
    route: 'senderFavicons.get',
    want: 'success',
    reason: 'fetches the icon from the sender domain on the internet',
  },
  {
    route: 'senderFavicons.get',
    want: 404,
    reason: 'a domain with no icon needs the internet to be known icon-less',
  },
  { route: 'contacts.gravatar', want: 'success', reason: 'calls gravatar.com' },
  ...(['success', 404, 409] as const).map((want) => ({
    route: 'ai.run',
    want,
    reason:
      'needs the assistant on (AI_PROVIDERS and a provider): the run never sends mail to a provider; routes/ai.test.ts covers it with a fake provider',
  })),
  ...(
    [
      ['ai.uploadFile', ['success', 400, 409]],
      ['ai.deleteFile', ['success']],
    ] as const
  ).flatMap(([route, wants]) =>
    wants.map(
      (want): Exemption => ({
        route,
        want,
        reason:
          'needs the assistant on (AI_PROVIDERS and a provider), which is asked before the file is looked at; routes/aiFiles.test.ts covers it with a fake provider',
      }),
    ),
  ),
  ...(['success', 404, 409] as const).map((want) => ({
    route: 'ai.chat',
    want,
    reason:
      'needs the assistant on (AI_PROVIDERS and a provider): the chat never sends mail to a provider; routes/aiChat.test.ts covers it with a fake provider',
  })),
  {
    route: 'categories.refreshSource',
    want: 'success',
    reason: 'only a URL source can be refreshed, and it fetches its list from the internet',
  },
  {
    route: 'categories.recategorize',
    want: 'success',
    reason: "rewrites the categories of the lab account's mail, which other fixtures read",
  },
  {
    route: 'categories.addSource',
    want: 409,
    reason:
      'a duplicate is turned back on by ON CONFLICT (201); the 409 is a defensive answer no request provokes',
  },
  {
    route: 'auth.register',
    want: 'success',
    reason: 'registration closes after the first user, which the run signs in as (or registers) at bootstrap',
  },
  {
    route: 'auth.deviceLogin',
    want: 403,
    reason: 'needs password sign-in switched off for the whole server, which every other case needs',
  },
  {
    route: 'auth.deviceLogin',
    want: 409,
    reason: 'needs 50 active devices on one user; the route tests of apps/api cover the cap',
  },
  ...(['auth.deviceEnrollmentSetup', 'auth.deviceEnrollmentEnable'] as const).map(
    (route): Exemption => ({
      route,
      want: 'success',
      reason:
        'needs a second factor required for the whole server and a user without one; apps/api authDevices.test.ts covers the enrollment',
    }),
  ),
  {
    route: 'auth.deviceEnrollmentEnable',
    want: 409,
    reason: 'needs 50 active devices on one user; apps/api authDevices.test.ts covers the cap',
  },
  {
    route: 'auth.lock',
    want: 403,
    reason:
      'refused only to a device token (bearer); the run signs in with cookies, apps/api authDevices.test.ts covers it',
  },
  {
    route: 'auth.pushVapidKey',
    want: 'success',
    reason: 'the run has no web push key; the 503 case checks the unconfigured answer',
  },
  {
    route: 'push.registerDevice',
    want: 'success',
    reason: 'the run has no VAPID key nor push relay; the 503 case checks the unconfigured answer',
  },
  {
    route: 'push.registerDevice',
    want: 409,
    reason: 'needs 20 installs registered first, which needs a relay (apps/api unit tests cover it)',
  },
  {
    route: 'push.unregisterDevice',
    want: 'success',
    reason: 'needs a registered install, which needs a relay (apps/api unit tests cover it)',
  },
  {
    route: 'auth.sendEmailOtp',
    want: 'success',
    reason: 'sends an e-mail code through the admin SMTP settings of the user: no mailbox to read it from',
  },
  { route: 'auth.verifyEmailOtp', want: 'success', reason: 'needs the e-mail code of auth.sendEmailOtp' },
  {
    route: 'auth.recoveryEmailConfirmPage',
    want: 'success',
    reason: 'needs the token mailed to a recovery address',
  },
  {
    route: 'auth.confirmRecoveryEmail',
    want: 'success',
    reason: 'needs the token mailed to a recovery address',
  },
  { route: 'auth.resetPassword', want: 'success', reason: 'needs the token mailed by the password reset' },
  {
    route: 'auth.totpChallenge',
    want: 'success',
    reason: 'needs a pending TOTP sign-in with a live authenticator code (the HAR journey does it)',
  },
  {
    route: 'auth.enrollmentSetup',
    want: 'success',
    reason: 'needs a user the admin forced to enroll in two-factor (the HAR journey does it)',
  },
  {
    route: 'auth.enrollmentEnable',
    want: 'success',
    reason: 'needs a live authenticator code (the HAR journey does it)',
  },
  {
    route: 'totp.setup',
    want: 400,
    reason: 'device_session needs a device token; covered by apps/api routes/deviceSettings.test.ts',
  },
  {
    route: 'totp.recoveryCodes',
    want: 'success',
    reason: 'needs two-factor on, so a live authenticator code (covered by the unit tests of apps/api)',
  },
  {
    route: 'passkeys.loginVerify',
    want: 'success',
    reason: 'needs a WebAuthn authenticator (covered by the unit tests of apps/api)',
  },
  {
    route: 'passkeys.confirmOptions',
    want: 'success',
    reason: 'needs a passkey of the user (covered by the unit tests of apps/api)',
  },
  {
    route: 'passkeys.confirmVerify',
    want: 'success',
    reason: 'needs a WebAuthn authenticator (covered by the unit tests of apps/api)',
  },
  {
    route: 'passkeys.registrationVerify',
    want: 'success',
    reason: 'needs a WebAuthn authenticator (covered by the unit tests of apps/api)',
  },
  {
    route: 'passkeys.rename',
    want: 'success',
    reason: 'needs a registered passkey, so a WebAuthn authenticator',
  },
  {
    route: 'passkeys.remove',
    want: 'success',
    reason: 'needs a registered passkey, so a WebAuthn authenticator',
  },
  {
    route: 'oidc.unlinkIdentity',
    want: 'success',
    reason: 'needs an identity linked through a real OIDC provider',
  },
  {
    route: 'admin.unlinkUserIdentity',
    want: 'success',
    reason: 'needs an identity linked through a real OIDC provider',
  },
  {
    route: 'auth.validateInvite',
    want: 'success',
    reason: 'the invite of the run is consumed by invitedUser() before any case can check it',
  },
  {
    route: 'calendar.addAccountFromMail',
    want: 'success',
    reason: 'the lab IMAP host serves no CalDAV; the 400 case checks the refusal',
  },
  {
    route: 'contacts.photo',
    want: 'success',
    reason: 'needs a contact with a photo, which the contract has no way to upload',
  },
  {
    route: 'addressBooks.importContacts',
    want: 409,
    reason: 'a second import of the same user while one runs: a race the sequential run cannot hold open',
  },
  { route: 'mail.getImage', want: 'success', reason: 'proxies a remote image from the internet' },
  {
    route: 'mail.getInlineImage',
    want: 'success',
    reason:
      'needs the URL a body gives, and no seeded mail holds an image over 2 KB (apps/api mail/inlineImageUrls.test.ts covers it)',
  },
  {
    route: 'calendar.subscribeIcs',
    want: 'success',
    reason:
      'fetches a feed from a public https address, which the contract run cannot reach (apps/api routes/calendarSubscriptions.test.ts covers it)',
  },
  {
    route: 'mailSend.getScheduledAttachment',
    want: 'success',
    reason: 'needs a scheduled message with an attachment, which needs the real engine',
  },
  {
    route: 'mailSend.sendScheduledAnyway',
    want: 'success',
    reason: 'only for a scheduled send in the uncertain state, which the lab cannot produce',
  },
  {
    route: 'mailSend.markScheduledSent',
    want: 'success',
    reason: 'only for a scheduled send in the uncertain state, which the lab cannot produce',
  },
  {
    route: 'calendar.answerShare',
    want: 'success',
    reason:
      'the lab has one user, and a share is addressed to another account: accepted and refused in apps/api calendarShares.test.ts',
  },
  {
    route: 'calendar.leaveShare',
    want: 'success',
    reason:
      'the lab has one user, and a share is addressed to another account: left in apps/api calendarShares.test.ts',
  },
  {
    route: 'calendar.setEventRecurrence',
    want: 403,
    reason: 'needs a calendar the server marks read-only; the lab Radicale has none',
  },
  {
    route: 'calendar.createCalendar',
    want: 403,
    reason: 'needs a CalDAV server that refuses MKCALENDAR (no right to create); the lab Radicale allows it',
  },
  {
    route: 'calendar.deleteCalendar',
    want: 403,
    reason:
      'needs a calendar the server marks read-only or refuses to delete; the lab Radicale deletes anything',
  },
  {
    route: 'calendar.addInvitation',
    want: 403,
    reason:
      'needs a CalDAV server that refuses the write (no right on the calendar); the lab Radicale allows it',
  },
  {
    route: 'calendar.addInvitation',
    want: 409,
    reason:
      'needs a CalDAV object already at that URL that the run has not synced, or a second call in flight',
  },
  {
    route: 'calendar.setEventReminders',
    want: 403,
    reason:
      'needs a calendar the server marks read-only; the lab Radicale gives write rights (apps/api calendarReminders.test.ts covers it)',
  },
  {
    route: 'calendar.setEventReminders',
    want: 409,
    reason:
      'needs the event changed on the server between sync and write (apps/api calendarReminders.test.ts covers it)',
  },
  {
    route: 'calendar.importIcs',
    want: 403,
    reason:
      'needs a calendar the server marks read-only or a server that refuses the writes; the lab Radicale gives write rights (apps/api calendarIcs.test.ts covers it)',
  },
  { route: 'rules.test', want: 'success', reason: 'V1.1: the rules engine is not wired (answers empty)' },
  {
    route: 'sieve.saveScript',
    want: 'success',
    reason: 'writes a raw script to ManageSieve, which the lab Dovecot only serves with the real engine',
  },
  {
    route: 'tasks.renameList',
    want: 409,
    reason:
      'read_only_list needs a list the lab Radicale refuses to change; the unit tests of apps/api cover it',
  },
  {
    route: 'tasks.deleteList',
    want: 409,
    reason:
      'read_only_list, or calendar_list (a list that also holds events): not set up in the lab; the unit tests of apps/api cover both',
  },
];

export const exemptions: readonly Exemption[] = [...justified, ...baseline];

/** V1 events the contract run cannot provoke in the lab. */
export const wsExemptions: readonly WsExemption[] = [
  {
    event: 'qr_pairing',
    reason:
      'sent when a phone claims a QR pairing (specs/api/auth.md#qr-sign-in): the run has no second client to scan the code',
  },
  {
    event: 'notification',
    reason:
      'only a rule problem adds one (ruleProblemNotifier, the engine onRuleProblem hook), and the contract run makes no inbox rule fail',
  },
  {
    event: 'calendar_reminder',
    reason:
      'sent on the minute a reminder is due, so the run would wait up to a minute for it: apps/api push/reminderPush.test.ts covers it on a clock of its own',
  },
  {
    event: 'exists_hint',
    reason:
      'the engine emits it, but apps/api drops it on purpose (ws/mapEvent.ts): the frontend ignores it, so no client can ever see it',
  },
  {
    event: 'rules_run_complete',
    reason:
      'sent when rules.run finishes, but main.ts wires no rules engine yet (#87): the route answers 503 (rules.run is newSkip). Remove this line with that skip',
  },
];
