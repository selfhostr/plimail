# Native app push API

Push notifications for the native apps (Android in Kotlin, iOS in SwiftUI). New in the rewrite (the old
backend had browser Web Push only, `auth.pushSubscribe`); asked on #49 for the mobile apps.
Contract: `packages/contract/src/api/push.ts`.

## How it fits the relay

The apps do not hold a Web Push endpoint of their own: FCM and APNs only know device tokens. The push relay
(`apps/push-relay`, see its README) turns one into the other, and it is the only place that holds the FCM
service account and the APNs key. The instance never sees an FCM or APNs token:

1. The app reads `push.config`: the instance's VAPID public key and the relay origin.
2. The app generates a P-256 key pair and a 16-byte auth secret (Web Push, RFC 8291), then calls the relay,
   `POST <relayUrl>/register {platform: "fcm" | "apns", deviceToken, applicationServerKey: vapidPublicKey,
   sandbox?}`, and gets `{endpoint, token}`.
3. The app calls `push.registerDevice` with that endpoint and its public keys.
4. On new mail the instance encrypts the payload for those keys (aes128gcm) and posts it to the endpoint with
   its VAPID signature and `X-Relay-Token` (`PUSH_RELAY_URL`, `PUSH_RELAY_TOKEN`). The relay forwards the
   ciphertext to FCM or APNs; the app decrypts it.
5. To stop for good (sign out, uninstall flow), the app calls `push.unregisterDevice`, then the relay's
   `DELETE /register/:token {deviceToken}` (only the device can prove that token).

Configuration: on the instance, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (as for browser push) and
`PUSH_RELAY_URL`, `PUSH_RELAY_TOKEN` (both or neither, https, token of 32 characters or more). On the relay,
`FCM_SERVICE_ACCOUNT_FILE` and the four `APNS_*` (see `apps/push-relay/relay.env.example`). Without a relay,
`push.config` answers `relayUrl: null` and `push.registerDevice` 503. `PUSH_RELAY_PREVIOUS_URLS` (optional, https,
comma separated): the former names of that relay, see [Changing the relay's name](#changing-the-relays-name).

Storage: `push_devices` (migration `0054_push_installs`, a new table the old backend ignores): one row per
install, at most 20 per user, deleted with the user. Endpoint and keys are capabilities: never listed,
never logged (logs carry the install id).

The endpoint is unique across users. The relay answers the same endpoint for the same phone and instance,
so when a second user registers it (a phone handed over, an app signed out of one account and into
another), the first user's row is deleted in the same transaction, with any browser subscription on that
endpoint: the phone only ever gets the mail of the last user who registered it.

An install lives as long as the sign-in that registered it, never one named in the body:

- registered with a device token (`Authorization: Bearer`, specs/api/auth.md#device-tokens): pushes only
  while that token is not revoked, was used in the last 90 days and is on the user's current session epoch
  (a password change or "sign out everywhere" ends it); `deviceTokenId` names it;
- registered with a cookie session: pushes only while that session exists, is unexpired and is on the
  current epoch; `auth.logout` of that session deletes it (a bearer `auth.logout` deletes the installs of
  its token).

The check runs at each send; an install whose sign-in is gone is deleted then. Until the `device_tokens`
table exists (its migration), an install can only come from a cookie session.

Every route needs a session (401 otherwise) and only reads or changes the session user's rows (INV-24).

`PushDevice`: `{ id: uuid, platform: "android" | "ios", deviceTokenId: string | null, appVersion, locale,
previews: boolean, createdAt (ISO), updatedAt (ISO), lastPushAt: ISO | null }`.

## Payload

The decrypted JSON an app gets for new mail, at most 2897 bytes (1760 with the post-quantum layer, below):

```json
{
  "v": 1,
  "type": "new_mail",
  "accountId": "uuid",
  "folder": "INBOX",
  "count": 2,
  "messageId": "uuid",
  "unreadCount": 14,
  "badgeCount": 17
}
```

- No mail content by default: the app fetches the message (`messageId`, the latest of the `count` new
  ones) over its authenticated connection. `unreadCount` (unread INBOX mail over the enabled accounts, the
  badge) is left out when it could not be read. `badgeCount` is what the app icon shows: `unreadCount` plus the unread
  chat messages (`unreadTotal` of `chat.me`, the very same count: muted and hidden conversations are left out, the message
  announced is in). It is left out when either part could not be read, so a wrong number never replaces a right one; a
  client uses `badgeCount`, else `unreadCount`, else leaves its icon alone. `unreadCount` keeps meaning mail only (Android
  adds the counts of its notifications up). The chat pushes, browser and native, carry `badgeCount` too, under the same rule.
  With the icon switched off in the settings, a client shows nothing.
- `from` (sender name, else address), `subject` and `preview` (the start of the text: the message's
  snippet, on one line, or « Encrypted message » in the language of the install, at most 600 JSON bytes; left out while the sync has not read it, which providers
  without the snippet index never do) are added only when the install registered with `previews: true`,
  cut on a grapheme boundary (ellipsis) to fit the relay's 3000-byte ciphertext cap (a smaller budget with
  the post-quantum layer): `preview` gives way first, then `subject`, then `from`. The snippet is read once per push; a failed read sends the push
  without it. What the phone then shows of them is its own setting (the iOS app: full, sender only, none).
- Who gets a push, when, and for which folders is the same as for browser push: nothing for a muted or
  disabled account, only to the browsers or only to the apps when the account notifies there alone (`notifications` of
  [accounts.update](accounts.md#accountsupdate)), only for the folders the account notifies about (`accounts.updateNotificationFolders`,
  INBOX by default), INBOX alerts as the engine filtered them (rules that mark read, INV-23), the same
  10-minute dedup of message ids (a message counts as pushed only once a browser or an app got it, so a
  push that reached no device is tried again on the next listing) and the same per-user budget (10 pushes a minute). The user's
  notification rules (muted threads, important senders, quiet hours, `auth.md#authpatchpreferences`) apply
  to native and browser pushes alike. The important-sender override (past quiet hours or a folder that is
  not notified) never applies in a folder whose special use is `\Junk` or `\Trash`, so a spoofed
  important sender in spam or deleted mail does not push; a Junk folder the account notifies about still
  pushes like any notified folder outside quiet hours; the apps may add the system's do-not-disturb. `PUSH_DISABLED` and `IMAP_READ_ONLY`
  stop native pushes too.
- Delivery: a send whose connection to the relay failed (ECONNRESET, ETIMEDOUT, ENOTFOUND, EAI_AGAIN,
  ECONNREFUSED, EPIPE, socket timeout) or that the relay answered 503 or 504 is tried once more after 2 s
  (a retry after a timeout may deliver twice). 502 (the relay already backed off on
  FCM or APNs) is not retried, nor any other error. The relay takes a number of pushes a minute from
  one instance (`X-Push-Limit` of its answers, 600 when it does not say) and the instance keeps to it, for all its
  users together (`packages/push/src/relayBudget.ts`). Someone who takes far more than the others is refused first,
  then the silent pushes. When the minute is spent, or on a 429, a real message waits once, 30 s at most, and tries
  again, unless the mail or the chat message was read or deleted meanwhile; a silent one is dropped. What is dropped leaves one warning a minute and user. 404 or 410 (the relay, or FCM/APNs through
  it, says the device is gone) deletes the install. Other failures are logged with the install id.
  `lastPushAt` is set on each delivered push.

## Calendar reminder

To an install that declared `calendar_reminder` (see [features](#features)), when a reminder of one of the user's
events comes due ([calendar.md#reminder-push](calendar.md#reminder-push)): a VALARM of the event or the user's
default reminder (`eventReminderMinutes`, 60 minutes unless changed). Same encryption, relay and delivery rules as
new mail (RFC 8291, the post-quantum layer when the install has a key), TTL 30 minutes, urgency high. The decrypted
JSON:

```json
{
  "v": 1,
  "type": "calendar_reminder",
  "key": "9f...||29956380",
  "eventId": "uuid",
  "recurrenceId": null,
  "at": "2026-12-17T08:00:00.000Z",
  "start": "2026-12-17T09:00:00.000Z",
  "end": "2026-12-17T10:00:00.000Z",
  "allDay": false,
  "summary": "Dentist",
  "location": "Bern"
}
```

- `key`: one reminder of one occurrence (`<eventId>|<recurrenceId or empty>|<minute of at>`), the key of
  `calendar.dueReminders`: the notification's identifier, so a second delivery replaces the first.
- `eventId`, `recurrenceId` (null, or the occurrence's RECURRENCE-ID as `calendar.listEvents` gives it): what the tap
  opens. `start`, `end`: UTC ISO, or plain dates for an all-day event (`end` exclusive). `at`: when it was due.
- `summary` (the title, possibly empty) and `location` (null when none) only when the install registered with
  `previews: true`, each at most 200 JSON bytes; without them the app shows the time alone.
- Quiet hours do not apply to reminders.

## Features

What an install says it can show beyond new mail, in `features` of `push.registerDevice`. Known:
`calendar_reminder` and `chat` ([Chat message](#chat-message)). An install that did not declare a feature never gets its pushes: the iOS app's notification
service shows a push it cannot read as « Nouveau message », and the Android app drops it. Kept in
`push_device_features` (migration `0075`), replaced by each registration.

## Chat message

To an install that declared the feature `chat` at registration (`features` of `push.registerDevice`, as for
`calendar_reminder`), when a team chat message arrives in one of the user's conversations, under the rules of
[chat.md#push-notifications](chat.md#push-notifications) (not the author, not while it is on their screen, not in
do-not-disturb, quiet hours let mentions through, one per conversation every 2 s). Same encryption, relay and
delivery rules as new mail, TTL 1 hour, urgency high. The decrypted JSON:

```json
{
  "v": 1,
  "type": "chat_message",
  "key": "chat:6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
  "conversationId": "6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
  "messageId": "7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
  "authorName": "Ann Example",
  "conversationName": "support",
  "mention": true,
  "excerpt": "@bob can you look at the disk alert?"
}
```

- `key`: `chat:<conversationId>`, the notification's identifier: a newer message of the conversation replaces
  the previous notification.
- `authorName` (a webhook's name for a webhook message) and `conversationName` (the team's name; for a direct
  message the author's name) are always there, at most 120 JSON bytes each; `mention`: the message mentions the
  user.
- `excerpt` (as `ChatLastMessage.excerpt`, at most 400 JSON bytes) only when the install registered with
  `previews: true`; without it the app shows the author and the conversation alone.
- An install that did not declare `chat` never gets it.

### Chat read

When the user reads a conversation on any device (`chat.markRead`, or an answer of theirs), and one of its messages was
pushed to their apps since the last read, the instance tells the apps to take that notification off. TTL 1 hour, urgency
low. The decrypted JSON:

```json
{
  "v": 1,
  "type": "chat_read",
  "key": "chat:6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
  "conversationId": "6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
  "messageId": "7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f"
}
```

- iOS (installs with `chat`): a silent push (Topic `sync`), as when mail changed. The app asks `chat.conversations` and
  removes the notifications of the conversations with nothing unread; [the icon](#the-iphones-icon) follows. Apple delivers a few silent pushes an hour and none
  to an app the user force-quit: the app does the same each time it comes to the front.
- Android (installs that declared `chat_read`): the app removes the notification `key`, unless it already shows a newer
  message than `messageId`.
- What was pushed is kept in memory: a read after a restart of the instance sends nothing.

### In a browser

The same message also goes, under the same rules and the same 2 s window (and not while they use Plimail on a visible page), to every browser subscription of the
user (`auth.pushSubscribe`, `push_subscriptions`), so a closed tab still hears of it. Web Push (VAPID, RFC 8291)
straight to the browser's push service, TTL 1 hour, urgency high; an expired subscription (404, 410) is removed.
The payload has the shape of the new mail push (`packages/push/src/payload.ts`), with `kind` set, and the same
privacy: the names and the text, which the service worker hides when the user chose to hide the content.

```json
{
  "kind": "chat_message",
  "title": "support",
  "body": "Ann Example: @bob can you look at the disk alert?",
  "icon": "/icon-512.png",
  "badge": "/badge-96.png",
  "url": "/chat?c=6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
  "key": "chat:6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
  "conversationId": "6f1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
  "chatMessageId": "7a1c2b1e-1d2a-4c3b-9e8f-0a1b2c3d4e5f",
  "mention": true
}
```

- `title`: the team's name, or the author's name for a direct message (at most 120 JSON bytes).
- `body`: `<author>: <excerpt>` in a team, the excerpt alone in a direct message (author at most 120 and excerpt
  at most 400 JSON bytes); the author alone when the message has no text (a file, a GIF).
- `url`: the conversation in the app; `key`: the notification's tag, so a newer message of the conversation
  replaces the previous notification. `mention`: the message mentions the user.
- No `messageId`: an older service worker reads it as a mail and would offer Mark as read and Archive. Such a
  worker shows `title` and `body` and opens `url`.

In a browser the service worker gives each kind its own look, whatever `icon` and `badge` the push carries: the icon
(mail dark, chat blue, calendar orange), the one-colour badge and the vibration of Android, and a word at the start of
the title in the browser's language (`Mail`, `Chat`, `Calendar`), which stays when the content is hidden. A browser
cannot choose the sound of a notification: for a chat message or a reminder the worker asks an open page of the app to
play the sound of the kind (`{type: 'SOUND', kind}`), and shows the notification silently when the page did.

### Without Web Push

A browser can refuse the subscription although the user allowed the notifications: Brave ships with Google's push
service turned off, a private window has none, a network blocks it; or the server has no VAPID keys. A page of such a
browser says `notify: true` in its `activity` ([ws.md#activity](../ws.md#activity)), and gets on `/ws`, as the event
[`push`](../ws.md#push), what the browser subscription would have got: new mail, chat messages and mentions, a
scheduled send that failed. It counts as one more browser of the user, after the same decisions (mute, folders, muted
threads, quiet hours, do-not-disturb, « computer only », activity, dedup, budget), and `PUSH_DISABLED` stops it too.

- It only works while Plimail is open in a tab, even in the background. The settings say so.
- The page hands it to the service worker, which shows it as a push: once for all the tabs, nothing while the user looks
  at Plimail, with the same tag, so a browser that gets both would show one.
- Calendar reminders have their own event (`calendar_reminder`), which already does this.
- Voice rooms send no push, so nothing here either.
- When Web Push works again, the page subscribes at its next load and stops saying `notify`.

## The iPhone's icon

When mail was read, moved or deleted elsewhere, the installs of the iOS app get a silent push (Topic `sync`,
`{"v":1,"type":"mail_changed"}`, TTL 1 hour, urgency low), at most one in 90 s per user. The app looks its notifications up,
removes those that are read or gone, and counts its icon again.

Apple does not promise a silent push: two or three an hour, none to an app the user force-quit, few in low power. So once
**nothing** is unread (`badgeCount` would be 0), the same push carries `X-App-Badge: 0`, and the relay sends it with
`aps.badge` 0 and `content-available`, no alert and no sound, as the type `alert`: iOS clears the icon by itself, and wakes
the app when it can.

- When: 4 s after the last mail was read, or the last conversation (`chat.markRead`), without the 90 s. Then not again at once
  until new mail came or a chat message reached one of the user's phones; the `mail_changed` pushes in between keep the zero,
  because Apple holds only the last push of an app for a phone that is off. TTL a day; urgency normal, low when repeated.
- Only zero is ever said outside the encryption. An exact count would tell the relay and Apple how much mail waits, at each
  read; « nothing unread » is all they learn. With something still unread the count waits for a silent push or the next
  notification: the icon then says too much, but it is right to say that something waits.
- The relay takes `X-App-Badge` with the Topic `sync` and the value `0` only, and ignores it otherwise. A relay from before
  ignores it always: the push is the silent one, as before. An app from before needs no update for the zero.
- When the count cannot be read, the push is the silent one.
- Android has no such number: the dot of the icon goes with the notifications.

## Post-quantum layer

An install that registered an X-Wing public key (`keys.xwing`, ML-KEM-768 + X25519,
draft-connolly-cfrg-xwing-kem; the iOS app from iOS 26) gets its JSON sealed to that key before the usual
RFC 8291 encryption: a push recorded on the way (Cloudflare, Apple, Google) and decrypted later with a
quantum computer stays closed while ML-KEM holds. The relay and the Web Push format do not change: the
X-Wing frame is the plaintext of the `aes128gcm` layer. Code: `packages/push/src/xwing.ts`; app side
`apps/ios/PlimailKit/Sources/PlimailPush/PushFrame.swift` and `XWingPush.swift`.

The plaintext of the RFC 8291 layer is one of:

- `{`…: the JSON payload above, as is (Android, iOS before 26, any install without an X-Wing key);
- `0x01 || enc || sealed`: X-Wing version 1. `enc` is the 1120-byte X-Wing encapsulation to the install's
  key, `sealed` the AES-256-GCM ciphertext of the JSON followed by its 16-byte tag. Key (32 bytes) and nonce
  (12 bytes): HKDF-SHA256 of the X-Wing shared secret, no salt, info `Plimail push X-Wing v1`, 44 bytes. The
  version byte is the GCM additional data.

Any other first byte is a format the app does not know: it shows its generic notification. The frame adds
1137 bytes, so the JSON gets 3000 − 103 (aes128gcm) − 1137 = 1760 bytes, which the previews give way to; the
relay's 3000-byte cap (4096 bytes of APNs payload once base64url) is unchanged.

Fallbacks, so that the layer never costs a notification and never leaks what it protects (fail closed):
a seal that fails (a key that no longer encapsulates) or a JSON too long for it drops `from`, `subject`
and `preview`, then seals the rest again, or sends it with RFC 8291 only when that fails too (a folder
path over about 1600 bytes). A warning with the install id is logged once per install and process. On the phone, an X-Wing frame that does not open (key gone,
another key, iOS before 26) shows the generic "Nouveau message" and is logged.

Storage: `push_devices.xwing_key` (base64url, nullable), added by migration `0066_push_device_xwing_key`. Until it has run, the
store neither writes nor reads it: a key in `push.registerDevice` is checked, not kept, and a warning says
so; every push is then RFC 8291 only.

Test vectors: `packages/push/scripts/xwing-vectors.ts` writes the same frozen bytes for both suites
(`packages/push/src/fixtures/xwing-vectors.json`, `apps/ios/PlimailKit/Tests/PlimailPushTests/XWingVectors.swift`).

## push.config

`GET /api/push/config`.

200 `{ "vapidPublicKey": string | null, "relayUrl": string | null }`. `vapidPublicKey` is null without VAPID
keys; `relayUrl` (an origin, no path) is null without `PUSH_RELAY_URL` or without VAPID keys. Native push
works only when both are set.

## push.listDevices

`GET /api/push/devices`.

200 `{ "devices": PushDevice[], "vapidPublicKey": string | null, "relayUrl": string | null }`, oldest first. The
Settings > Security device list shows them next to the device tokens, matched by `deviceTokenId`. `vapidPublicKey` and
`relayUrl` are those of `push.config` (absent from an older instance): with them this one call is all an app needs to
know whether its registration still stands.

### Keeping a registration alive

Nobody tells an app that its registration is dead: the instance deletes the install when the relay answers 404 or 410,
and keeps one it can no longer reach after its VAPID key or its relay changed (the relay answers 401 or 403). The app
asks. The rule, for both apps:

- With push on, signed in and a network: compare what the app kept with the present push token and instance; if either
  differs, register again. Otherwise call `push.listDevices` once a week, and once after an update of the app. Look
  without waiting for the app to be opened, when the system allows it.
- The install is not in `devices`: register with the relay. **Another** relay token than before: it had forgotten the
  phone, so call `push.registerDevice`. **The same** token: the relay still knows the phone, so the user removed it from
  another device: stay off, and say so.
- The install is there, but `vapidPublicKey` or `relayUrl` are not those it was registered with: register again, then
  `push.unregisterDevice` on the old install.
- The install is there and nothing was delivered (`lastPushAt`) nor registered for 30 days: register again. The relay
  drops a registration that never got a push after 60 days, and takes this for a use.
- Lost twice with no push delivered between: ask FCM or APNs for a new push token first. After a loss, look again a day
  later rather than a week.
- At most one attempt an hour by the app itself, noted before it starts. An attempt never starts another one. A tap of
  the user does not wait.
- When it could not be put right, the notification settings say it in one sentence with a button.

### Changing the relay's name

A phone's endpoint is stored with the relay's name in it, and the path `/push/<token>` is the same under every name of
one relay (or of a new relay that holds a copy of its database). With the new name in `PUSH_RELAY_URL` and the former one
in `PUSH_RELAY_PREVIOUS_URLS`:

- at each start, before anything is sent, the endpoints under a former name are put under the present one, path and
  install id unchanged. If that endpoint has a row already, the one registered last stays. The log says how many were
  `moved` and `replaced`, never an endpoint. If it fails the start goes on, and those phones are still pushed to under
  the former name;
- `push.registerDevice` takes an endpoint under a former name and keeps it under the present one;
- `X-Relay-Token` goes to these names only. Without the setting, a phone left under another name gets nothing (401).

The apps see the new `relayUrl` at their weekly look, register with it, get the same relay token and keep their install.
Those that never look (Android up to 0.1.32) are reached all the same.

In this order, or phones are lost:

1. The new relay answers under both names (`RELAY_PUBLIC_URL`, `RELAY_OTHER_PUBLIC_URLS`), with the same `RELAY_INSTANCES`,
   Firebase project and Apple app ids. Try it with one phone.
2. Update the instance to a version that knows `PUSH_RELAY_PREVIOUS_URLS`, relay settings unchanged.
3. Stop the former relay, **then** copy its database (`plimail-push-relay backup`), start the new relay on the copy (stopped
   first, no file of its trial database left), and
   send the former name to the new relay. The former relay never answers again. A phone that registered with it after the
   copy is unknown to the new one (404, the instance drops it), and if the former relay still answers, its app takes the
   loss for a removal by the user and stays off.
4. On the instance, set `PUSH_RELAY_URL` to the new name and `PUSH_RELAY_PREVIOUS_URLS` to the former one,
   `PUSH_RELAY_TOKEN` unchanged, and restart. Check `phones moved to the relay` in the log and a real push on each platform.
5. Keep the former name answering until no app uses it (the relay's counters by name). Then take it out of
   `PUSH_RELAY_PREVIOUS_URLS`, before giving up the name: whoever gets it next must not be sent the token.

Way back after step 4: swap the two settings and restart, the former name still going to the new relay. To go back to
the former relay itself, stop the new one and copy its database back first.

## push.registerDevice

`POST /api/push/devices`. Body:

- `platform`: `android` or `ios`.
- `endpoint`: what the relay answered, at most 2048 characters. Must be `https` on the configured relay's
  origin (or a [former name](#changing-the-relays-name) of it), path `/push/<token>`: any other endpoint is 400 `Push endpoint is not on this instance's relay.`
  (browsers keep using `auth.pushSubscribe`).
- `keys`: `{ p256dh, auth, xwing? }`, base64url, the uncompressed P-256 public key (65 bytes, starting 0x04)
  and the 16-byte auth secret; anything else is 400. `xwing` (optional): the install's X-Wing public key,
  1216 bytes (1622 characters, no padding), for the post-quantum layer; one of another size or that does not
  encapsulate (ML-KEM's modulus check) is 400 too. Registering without it clears a key registered before.
- `appVersion`: 1 to 32 characters. `locale`: BCP 47 (`fr-CH`), for the app's own wording.
- `previews` (optional, default false): let pushes carry the sender, the subject and the start of the text.
- `features` (optional): the pushes the install can show beyond new mail, at most 20 names of 1 to 40 lower case
  letters, digits and `_`, starting with a letter (anything else is 400). Those the instance knows are kept
  (`calendar_reminder` and `chat`, see [Features](#features)), others ignored. Each registration replaces the list: one without
  `features` clears it.

The sign-in it is tied to is the request's own (see above); a `deviceTokenId` in the body is ignored.
Registering the same endpoint again updates the row (keys, versions, locale, previews, features, sign-in) and keeps
its id; registered by another user, it becomes theirs (new id). A browser subscription on the same endpoint
(`push_subscriptions`) is deleted, so the device is not pushed twice.

200 `{ "device": PushDevice }`. 400 for an invalid body or an endpoint off the relay. 409 `Too many
devices registered: remove one first.` when the user already has 20 other installs. 503 `Native push is not
configured on this server.` without VAPID keys or relay. 429 `Too many push registrations. Try again in
a minute.` with `Retry-After` (seconds) past 30 calls a minute per user (each call is a transaction under an
advisory lock; an app registers at start and when its push token changes). A body that fails validation
answers 400 and is not counted; every other call counts, before the relay check.

## push.unregisterDevice

`DELETE /api/push/devices/:id`. Deletes the install: no more pushes to it. The app then also unregisters from
the relay with its device token.

200 `{ "ok": true }`. 400 `Invalid id` when `id` is not a uuid. 404 `Device not found` when the user has no
such install.

Source: none in the old backend (new routes); the relay protocol is `apps/push-relay/src/routes.rs`, the
alerting rules are `packages/push/src/notify.ts` and `apps/api/src/push/notifier.ts`.
