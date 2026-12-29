# Mail without a network, on the phone

One rule for the iPhone and Android apps. The case to serve: a boarding pass received this morning, never opened,
shown at the airport with no network, or on a Wi-Fi that is connected and answers nothing.

## What the phone keeps, without the user doing anything

- **Mail of the last 30 days** of every inbox and sent folder, plus the starred messages of those folders:
  headers and body with its inline images, whether or not it was opened. Messages opened from anywhere else stay
  kept as today (the last 200). Never junk or trash unless opened.
- **Their attachments**: up to 5 MB each on any network, up to 25 MB each on an unmetered one. Inline images do not
  count as attachments. PDF and `.pkpass` files first, then the newest messages first.
- **At most 500 MB** in all. Past it, attachments go first (oldest message first), then bodies. Less than 1 GB free
  on the phone: no new attachment is kept.
- No remote image, ever: fetching them would tell the sender the mail was read.
- An encrypted (OpenPGP) message is kept as received; the phone never stores its plaintext.

- **The agenda**: the months read from 3 before the current one to 12 after it, with the names and colours of the calendars.
  Written a moment after a change, shown at the next start until the server answers, with the same line as the mail list
  when it could not be read again. Changes still ask for a connection.

No setting. Values are constants in one place.

## When it is downloaded

- After each list refresh in the foreground, and in the background: on a new-mail push when the system allows it,
  and in a periodic task (iOS `BGAppRefreshTask`, Android WorkManager) as the system schedules it.
- Bodies through `mail.getBody` with `prefetch=1`. `204` with `X-Prefetch: later`, a `429` or a `503`: stop for this
  account, try again at the next pass, never in a loop. Two requests at a time at most, and none while the user
  waits for something on screen.
- `204` with `X-Prefetch: repair` (a stored body whose inline images are to be fetched again: a boarding pass with its
  bar code in the mail): the app asks for that message once more **without** `prefetch=1`, once per message and ten per
  pass at most. The server repairs it, or serves it as it is after a failed repair. This marks nothing read.
- Data Saver / Low Data Mode, or a low battery: bodies only, in the foreground only.
- **Background work never renews the device token** (`auth.deviceRefresh`): only the app on the screen does. A phone
  left in a drawer so loses its access when its token ends (90 days after the last renewal, 30 for an admin), however
  much it downloads. Its requests count as a use, with their address: the list of devices must show them, and no
  header may hide them, or a stolen token could read mail unseen.
- **Nothing is marked read by a download**, and no read receipt or notification changes.

## Reading without a network

- "Without a network" is also a server that does not answer. A kept message shows at once; the server's copy
  replaces it when it comes. No screen waits for the server when the phone holds the content.
- **"The server answers" means a JSON answer of our API, in the expected shape, on a valid certificate.** Anything else
  is "no server": a timeout, a `5xx`, and above all the sign-in page of an airport Wi-Fi (a redirect, a `200` or a
  `401` in HTML, a wrong certificate). "No server" never signs out, never erases, never opens the app, and never
  counts as a PIN the server refused. Only our own `401` in JSON ends a session. A redirect to another host is not
  followed, so that the token never leaves for it.
- At launch, a kept session opens within 3 seconds whatever the network does; the server confirms it later. The iPhone app
  waits for nothing: its first frame shows the list the user left, from the phone, behind the lock when it is due. The
  server's answer then applies: a refused session leads to the sign-in, a PIN set or a delay shortened elsewhere locks. What
  is kept is not shown after a sign-in that did not end, since it may be the previous person's.
- No logo and no loading screen of the app's own: the system's launch screen is the empty ground of the first screen.
- A kept attachment opens, and shares, from the phone. One that is not kept says so in one short sentence.
- The search looks through the kept mail (sender, subject, body text) when the server cannot be reached.
- The list needs no mark on kept messages; the "Hors ligne" line stays as it is.
- Actions that change mail still ask for a connection, as today.

## The lock without a network

The PIN is checked by the server, so a phone without Face ID or a fingerprint is locked out of its own mail offline.

- **Face ID, Touch ID and the Android fingerprint or face open the app without a network**, at a cold launch as on a
  return, whether there is no network or a server that does not answer. The request appears as soon as the lock
  screen does, and neither waits for a request to the server. Coming back online does not lock the app again.
- After an unlock the server accepted, the phone keeps a verifier of the PIN: a salted slow hash (PBKDF2-HMAC-SHA256,
  600 000 rounds or more) stored only in the Keychain (`WhenUnlockedThisDeviceOnly`), and on Android sealed by a
  non-exportable Keystore key. Never the PIN, never in a log or a backup.
- It is used only when the server cannot be reached. A server that answers always decides.
- Wrong tries are counted on disk **before** each check, and survive a restart. The fifth wrong one signs the phone
  out and erases the kept mail, as the server does. Only a server unlock, or a right PIN, clears the count.
- Wrong tries offline and online add up on the phone. Online, the server decides of the sign-out; the phone's count erases
  only at a wrong try made offline. If a right PIN's reset of the count cannot be written, the verifier is dropped rather
  than left at five.
- A strong biometric unlock (Face ID, Touch ID, Android class 3) clears the count too: it is the owner. A weak one does not.
- The verifier goes with the PIN's change or removal, the sign-out and a refused session. A PIN changed elsewhere shows as
  another `lockPinVersion` in `auth.me`: the phone then drops the verifier it has. After a change made on this phone it
  makes a new one and takes the version of the next answer as its own. A server without the field changes nothing.

## What the app switcher shows

- No PIN: the app hides nothing, and nothing covers it when it comes back.
- A PIN (iPhone): the app stays as it is while it is only inactive (the switcher being opened, the notification or control
  centre). Once in the background, an empty ground covers it, over the sheets too, before iOS takes its picture. On return the
  lock is decided before the first frame: within the delay the cover is gone by then, past it the cover stays until the lock
  screen is up.
- A screen with a code, a key or a password is covered in the same way, PIN or not.

## What must disappear

- Sign-out, a refused session, a removed account: everything of it, attachments included. One exception, at a refused
  session: [what is being moved](#an-event-being-moved).
- A message deleted, or moved to junk or trash, here or elsewhere: at the next refresh that shows it gone.
- Files are out of the backups and in the app's private storage. iOS: `NSFileProtectionComplete`, or
  `CompleteUnlessOpen` where a background download writes while the phone is locked; nothing weaker. An attachment
  opened by another app goes through a temporary copy or a content URI, never the kept file's path.

## An event being moved

An event (Android: a contact too) that goes to another account is deleted where it was and created where it is wanted: the
server cannot move it. In between it exists only on the phone, and a kill, a lost network or a refused session must not
lose it.

- **Before the delete**, the phone writes a record: what is to be created, the person and the server, the id of the
  original and the key that made it, the [create key](api/calendar.md#create-keys) of the creation to come, the time, the
  step. Not written: nothing is deleted, and the save says so. The step moves on before the creation is sent. The record goes
  once the creation is known done, or the delete was refused.
- App storage, out of the backups, written whole or not at all, protected as the messages being written, never logged. A
  record that cannot be read is left alone.
- **At a launch, a return, an unlock or a new connection**, for the same person on the same server, with the lock open, and
  never while a form or a save has the move in hand:
  - the original is there: nothing is deleted or created, and the person is told;
  - it is gone: the creation is sent with the kept key and content, which makes no second event and no second invitation;
  - no answer, a 5xx, `busy`, a refused session: nothing is concluded, the next occasion asks again.
- **Gone** is a 404 of the id _and_ `create_gone` for the key that made it. The 404 alone also comes after a sync gave the
  event another id, or when its reminders cannot be read.
- **Nothing is created by itself**, and a notice opens the form filled in, when the server refuses, says `create_gone` or
  `create_changed`, takes no keys (`createKeys` of `auth.me`, asked each time), or may have forgotten the key (29 days). The
  notice says that the event may be there when a creation had been sent. Once told, only the person decides, at the next
  launches too: they may have made the event again by hand. The same goes for an original said to be there that is gone
  later. The form opened again carries the kept key while it is usable.
- The notice of an original still there opens the form again too, with what was typed. A save from it is a new decision of the
  person: the event is changed where it is, or its move starts again and can end by itself.
- The record stays until the event is created, saved from that form, or given up by the person.
- **Sign-out asked for**: five seconds at most to end the moves, then a question: try again, sign out and lose them, or
  stay. On the lock screen nothing is sent, and the question names no event.
- **Session refused by the server**: the record stays, shown to nobody. The same person on the same server finds it;
  the sign-in of anybody else, or on another server, erases it unread.
- Android differs in this: the person is known by the server and the username; the notices show in the Agenda and Contacts
  tabs; an answered delete is a proof that the original is gone.

## Must be tested

1. A message never opened, with a PDF: kept, network cut, app killed, launched, the message and the PDF open.
2. The same with a server that accepts the connection and never answers: the inbox within 3 seconds.
3. Downloads leave the message unread on the server, a message answered `repair` included, and its inline image shows
   offline.
4. PIN offline: right, wrong, five wrong across a restart (erased), PIN changed on the web meanwhile.
5. Biometrics offline: app killed, launched in plane mode, then with a mute server: the request appears within
   3 seconds and opens the kept mail; the network coming back does not lock it again.
6. A captive Wi-Fi: redirect, `200` in HTML, `401` in HTML, wrong certificate, at launch, at unlock, at a refresh and
   at an attachment: still signed in, nothing erased, the kept mail opens, the HTML is never kept as a mail or a file.
7. Limits: 500 MB reached, large file on a metered network, `later`, `429`.
8. Sign-out during a download: nothing is written after the erase.
9. Upgrade from the current version: still signed in, the mail already kept is still there.
10. A move killed before the delete, after it, and after the creation: one event at the end, in one calendar. The same with
    somebody else signed in meanwhile: nothing of it is left, shown or sent.
