# API: contact groups

Scope: `/api/contact-groups`, the named sets of the user's own contacts (the `contacts` table: the ones added
by hand and the ones collected from sent mail). Contract: `packages/contract/src/api/contact-groups.ts`. Code:
`apps/api/src/contacts/groups.ts` and `routes/contactGroups.ts`. Behaviour of the old backend
(`routes/contactGroups.js`, `services/contactGroups.js`), described, not copied.

## Conventions

- Auth: session cookie, else `401 { "error": "Not authenticated" }`; mutating calls need the CSRF header like
  every `/api` write.
- Errors are `{ "error": string }`. A server fault is `500 Failed to <verb> group`, logged.
- Data model: tables `contact_groups` (`user_id`, `address_book_id`, `uid`, `name`, `source`) and
  `contact_group_members` (`group_id`, `contact_id`), both from the old schema; no migration. A group made
  here is `source = 'local'` and lives in the user's `Personal` address book (created on demand). A group of
  `source = 'category'` mirrors the CATEGORIES of a card a CardDAV client pushed: it is listed and read, never
  changed here (`403`).
- A group has no effect on a card's vCard: only `category` groups become CATEGORIES (`contacts.update`). V1 does
  not serve `local` groups to CardDAV clients as `KIND:group` cards.
- Ownership: every query carries the session's user. A group or contact of another user answers `404`, exactly
  like an unknown id; a non-UUID id is `404` too.
- Name: trimmed, inner whitespace collapsed to one space, 1 to 100 characters, unique per user ignoring case
  (`lower(name)`, whatever the source). At most 200 groups per user.
- Writes bump the address book's sync token.

## contactGroups.list

`GET /api/contact-groups`. `200 { groups: [{ id, name, source, member_count, created_at, updated_at }] }`,
ordered by `lower(name)`.

## contactGroups.suggest

`GET /api/contact-groups/suggest?q=`. The composer's recipient autocomplete. `q` is trimmed: shorter than 2
characters answers `200 { groups: [] }`, longer than 100 `400 Query too long`. Otherwise up to 5 groups whose
name contains `q` (case-insensitive, `%` and `_` literal), `200 { groups: [{ id, name, members: [{ name, email }] }] }`
with only the members that have a primary address, ordered by name.

## contactGroups.get

`GET /api/contact-groups/:id`. `200 { id, name, source, members: [{ id, display_name, primary_email,
has_contact_photo }] }`, members ordered by name. `404 Group not found`.

## contactGroups.create

`POST /api/contact-groups` `{ name }`. `201` the group (`member_count: 0`). `400 A group name is required`
(missing, not a string, blank), `400 Group name too long`, `400 You can keep at most 200 groups`,
`409 A group with that name already exists`.

## contactGroups.rename

`PATCH /api/contact-groups/:id` `{ name }`. `200` the group. `400` as create; `403 This group comes from the
address book and is read-only`; `404 Group not found`; `409` as create (renaming to its own name in another
case is fine).

## contactGroups.delete

`DELETE /api/contact-groups/:id`. `200 { ok: true }`. Removes the group and its memberships, never a contact.
`403` for a `category` group, `404 Group not found`.

## contactGroups.addMembers

`POST /api/contact-groups/:id/members` `{ contactIds: string[] }`. `200` the group as `contactGroups.get`
answers it. Ids already members are kept. `400 contactIds must be a non-empty array` (absent, empty, more than
1000, not strings). If any id is not one of the user's contacts (unknown, someone else's, not a UUID) the call
adds nothing and answers `404 Contact not found`. `403` for a `category` group, `404 Group not found`.

## contactGroups.removeMember

`DELETE /api/contact-groups/:id/members/:contactId`. `200 { ok: true }`, also when the contact was not a member.
`403` for a `category` group, `404 Group not found`.
