# Plimail's contacts in the phone

One setting, « Afficher mes contacts dans le téléphone » (Réglages › Contacts), off by default: the contacts of Plimail then show
in the phone's Contacts, in the apps that read them, and for a call or a message from them.

**One way only: from Plimail to the phone.** The app never reads the phone's contacts, never asks for the permission to, and sends
nothing of them to the server. The contacts are read only in the phone.

## On the iPhone

Apple's Contact Provider framework (`ContactProviderExtension`, iOS 18 and later; the setting does not show before). The contacts
are a source of their own, apart from iCloud's and never written into it. The person can also turn the source off in the phone's
Settings › Apps › Contacts, and deleting the app removes it.

- The app is the only one that asks the server. It writes a copy into the App Group's container (`PhoneContacts/`), then calls
  `ContactProviderManager.signalEnumerator()`. iOS starts the extension (`<bundle id>.contacts`, no entitlement but the App Group),
  which answers from the copy. The extension has no network code. iOS also comes by itself, mostly at night on the charger.
- iOS keeps a position (the "sync anchor") and gives it back: `epoch` (one per copy), `revision` (one per reading that changed
  something) and the last contact given within it. A position of an erased copy, or older than the last 5000 deletions, is
  answered `changeAnchorExpired`: iOS empties its list, and reads everything when it is asked once more, which the app does.
- A contact keeps the server's id in the phone: a change updates it, never adds a second one. A contact with a photo is taken away
  and given anew under another id instead: iOS 26.2 stops the extension when a contact it has comes with another photo, and no later
  change would get through.

Two things Apple promises and a developer reported otherwise on its forums, to be checked on a real iPhone at each new iOS: the
caller's name (thread 859345: the photo shows but not the name, and nothing while locked) and the source leaving with a deleted app
(thread 804999: it stays until a restart on iOS 26).

## Which contacts

- Every CardDAV address book of the user's accounts, and the contacts added in Plimail itself. Addresses only collected from sent
  mail stay out.
- With several books, each can be left out. All are shown by default, one added later included.
- The same person in two books shows once: a contact goes when another one of the same name has all its addresses and numbers
  (accents, case and spaces aside) and the same organisation, or it has none. The fuller one stays, else the account's.
- At most 5000 contacts per book, as `addressBooks.listContacts` gives.

## What the copy holds

Name, organisation, numbers, addresses (e-mail and postal), birthday, and a photo of 320 pixels at most. Not the note, the
categories, nor how often somebody was written to. The postal addresses, the birthday and the photo come contact by contact: they
are read once per version (`etag`), two at a time, up to 60 per background pass, and the contacts show without them meanwhile.

Files are protected **until the first unlock after a restart** (`completeUntilFirstUserAuthentication`), weaker than the kept mail's
(specs/mobile-offline.md): iOS reads the copy while the phone is locked, and a stricter class would make those readings fail. They
are out of the backups. A copy that exists and cannot be read is an error, never an empty list, which would empty the phone.

## When it follows

At launch, on return, after a mail list was read and in the background refresh, at most every 5 minutes; at once after a contact,
an account or a book was changed in the app. A server or a book that does not answer takes nothing away.

## What must disappear

- Turned off, signed out, a refused session, somebody else signed in: the copy is erased at once, nothing under way can write it
  back, and the source is disabled. An app stopped in between finishes at its next launch.
- A removed account or a hidden book: its contacts, the hidden book without waiting for the server.
- The person's own contacts are never touched.

## The lock

The app's PIN protects the app, not the phone's Contacts: once turned on, these contacts are readable by whoever holds the unlocked
phone, and by every app allowed to read contacts. The setting says so in its one line.

## Must be tested

1. Off by default; turned on: every book; a book left out; turned off: nothing left in Contacts, in the App Group or on disk.
2. A contact added, changed and deleted on the server: the same in the phone after a refresh, without a double.
3. Sign-out during a reading: nothing written after the erase.
4. A sign-out with the app killed at once: gone at the next launch.
5. A server that does not answer: nothing disappears.
6. The person's own contacts, before and after: the same.
