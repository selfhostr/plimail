# Plimail's contacts in the phone: Android

« Afficher mes contacts dans le téléphone » (Réglages › Contacts), off by default. One way only, from Plimail to the phone: the
Contacts app, the other apps and the name of a caller. Plimail never reads the person's own contacts and sends nothing from
the phone to the server.

## What is written

- The CardDAV address books, and the server's own contacts kept by hand. Not those collected from the mail sent: nobody chose
  them. « Carnets affichés » leaves out any of them once there is an address book; a new one shows by itself.
- Name, organisation, phones, emails, postal addresses, birthday, and the photo at 256 px at most. Never the notes. The server's
  own contacts have no address nor birthday in the API: nothing of these for them.
- Someone in two of Plimail's books is written once, by the iPhone's rule (specs/mobile-phone-contacts.md): the same name, and
  nothing the other one does not say; the fuller one stays, else the address book's.
- Someone who is also in the person's own contacts shows as one in most Contacts apps: Android joins the two on screen, each stays as it was.

## How

- An account of the phone of our own type (the app's id, `phone_contacts_account_type`), named after the username, carries them.
  It signs nobody in and holds no secret. Android erases its contacts when it is removed and when the app is uninstalled.
- `WRITE_CONTACTS` only, asked when the setting is turned on. Without `READ_CONTACTS` the app **cannot** see the person's
  contacts, whatever its code does. So it reads nothing back: `phone-contacts.json` (private, never backed up, gone when the
  setting is off) remembers for each contact its id, its row in the phone and digests, no name and no number.
- Every update and delete is limited by the provider to our account name and type (`PhoneContactsWriter.own`). A value is added
  only to a row created, or checked to be that contact of ours, in the same transaction.
- Contacts are marked read-only, and `res/xml/contacts.xml` offers no edition.
- The app keeps no copy of the contacts, so a pass (`PhoneContacts.pass`) lists them, asks for the cards whose version changed
  (two at a time), and writes those whose content changed, 400 operations per transaction at most.
- Only a complete answer removes contacts: not a failure, a truncated list, or pages that do not add up.
- Passes: when turned on, after a change made in the app, a pull on the contacts list, a return to the app or the hourly
  background work of the mail (at most every 15 minutes for these last two). WorkManager, no foreground service.

## When it is cut short

A contact is noted as « about to be written » before it is; each batch is in the phone in whole or not at all. The next pass
writes again what it is not sure of, deleting the contact's id first: never twice, never forgotten. The phone's whole contacts
storage erased by the user is noticed too, and written again. One of our contacts deleted alone by another app is not: turning
the setting off and on puts it back.

## What must disappear

Turned off, signed out, session refused, fifth wrong PIN, another person signed in: at once (`ForgetPerson`), or at the next start if
the process ended before. Permission taken back: the account is removed at the next start or pass, and Android erases its contacts.
Account removed in Android's settings: the setting is off.

## The app lock

It does not cover these contacts: they are the phone's, readable by whoever holds it unlocked, by every app with access to
contacts, and a caller's name shows on the lock screen. They may also reach a car, a watch, or a copy the person makes of their contacts.
Turning the setting on is that choice; it can only be changed behind the lock.

## Why not a directory

A `ContactsContract.Directory` provider writes nothing in the phone, but it answers searches only: its contacts are not in the
list of the Contacts app. For an app that targets Android 17, Android asks it for `WRITE_CONTACTS` or
`MANAGE_CONTACTS`, and for `READ_CALL_LOG` to name callers: more permissions for less.

## Google Play (read on 2026-12-29)

| When                | What                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Now (target API 36) | `WRITE_CONTACTS` has no declaration of its own. The declaration that opened in September 2026 is for `READ_CONTACTS`, which we do not ask for.                                                                                                                                                                                                         |
| August 2027         | The `MANAGE_CONTACTS` policy applies; its declaration form comes in summer 2027.                                                                                                                                                                                                                                                                       |
| Target API 38       | `WRITE_CONTACTS` no longer works: no dialog, writes refused. The app then needs `MANAGE_CONTACTS`, a special access given in Android's settings, and a declaration that the system's edit screens are not enough. « Enterprise sync adapters » are an example Google gives; whether a mail app that shows its contacts qualifies is Google's decision. |

**Before the app targets API 38**, ask for `MANAGE_CONTACTS` or remove the setting: with neither, the switch says the access is
refused. `MANAGE_CONTACTS` also lets an app read contacts; « cannot see the person's contacts » then becomes a promise of
the code. Sources: [permissions policy](https://support.google.com/googleplay/android-developer/answer/16935362),
[Android developers blog](https://developer.android.com/blog/posts/reliable-way-to-add-and-edit-contacts-android),
[Directory](https://developer.android.com/reference/android/provider/ContactsContract.Directory).

### Data safety form

- Collected: nothing new. No contact is read from the phone; the contacts typed in Plimail go to the user's own server as before.
- Shared: contacts handed to other apps on the phone count as sharing, except after an action of the user who expects it.
  The setting is off, named for what it does, and asks for the permission: that exception. Nothing to change in the form.
- Privacy policy: add « If you turn it on, Plimail writes your Plimail contacts in your phone's contacts, where the other apps you
  allowed can read them. It never reads your phone's contacts. Turning it off or signing out removes them. »
