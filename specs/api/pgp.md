# OpenPGP keys

The user's own OpenPGP keys and their keyring of correspondents' public keys. Contract:
`packages/contract/src/api/pgp.ts`. Every route needs a session. None is on the API token allowlist: these
are the keys to the user's encrypted mail. `pgp.kdf` and `pgp.verifyPassword` are in `v1-1-empty.md`.

All cryptography happens in the browser (OpenPGP.js): keys are generated and unlocked there, messages are
encrypted, signed, decrypted and verified there. The server stores keys, checks their shape and answers
which key to use for an address. It never sees a passphrase, and it refuses to store a private key that is
not protected by one (`400 unprotected_key`). A private key is returned only to its owner, still
encrypted with its passphrase. Every query is scoped to the session's user: another user's key is simply
`404`.

## pgp.listKeys

`GET /api/pgp/keys`. `200 { keys: PgpOwnKey[] }`, oldest first, `Cache-Control: no-store`.

## pgp.addKey

`POST /api/pgp/keys`. Body `{ armoredPrivate, accountId?, protection?, auto? }` (`armoredPublic` is
accepted and ignored: the public key is derived from the private one). `201 { key }`.

- `400 invalid_key`: not one armored private key; `400 unprotected_key`: a secret packet without a
  passphrase; `400 no_email`: no address in the user IDs.
- `404`: `accountId` is not one of the user's accounts.
- `409 duplicate`: the same fingerprint is already stored.
- At most 50 keys per user (`400 Too many keys`).
- `auto: true`: a key the web app generated itself at the first Sign or Send encrypted. It must hold one
  address and be protected with the Plimail password (`protection: 'login'`), else `400 invalid_auto_key`.
  Stored in `pgp_keys.auto_email` (the address), the column the old backend marks its generated keys with,
  so no migration is needed and a rollback reads them the same way. A stale generated key for the address
  gives it up first; any other key for the address that is not stale answers `409 exists` (two requests at
  once are settled by the unique index on `(user_id, auto_email)`). `PgpOwnKey.auto` is true for these keys.
  Source: backend/src/services/pgpKeyring.js:84-115.

## pgp.setProtection

`PUT /api/pgp/keys/protection`. Body `{ keys: [{ id, armoredPrivate, protection }] }`: the same keys
encrypted another way, all or none. Each must be the stored key, still protected. `200 { updated }`.

## pgp.patchKey

`PATCH /api/pgp/keys/:id`. Body `{ stale?, accountId? }`. `stale` is only meaningful for a `login` key.
`accountId` associates the key with one of the user's accounts, or `null` for none (`404` when the account
is not the user's). `200 { ok: true }`; `404` for a key that is not the user's.

## pgp.removeKey

`DELETE /api/pgp/keys/:id`. `200 { ok: true }`; `404` for a key that is not the user's.

## pgp.listKeyring

`GET /api/pgp/keyring`. `200 { keys: PgpKeyringEntry[] }`, one row per address and key.

## pgp.addToKeyring

`POST /api/pgp/keyring`. Body `{ armored, source?, email? }`. One row per address in the user IDs of each
public key (only `email` when given). A private key is refused (`400`). `source: "wkd"` is refused: the
directory adds its own finds. `201 { added }`.

## pgp.setVerified

`PATCH /api/pgp/keyring/:fingerprint`. Body `{ verified }`. `404` when the user has no such key.

## pgp.removeFromKeyring

`DELETE /api/pgp/keyring/:fingerprint`. `404` when the user has no such key.

## pgp.lookup

`POST /api/pgp/lookup`. Body `{ emails (at most 50), local? }`. The key to encrypt to for each address, one
per address, in this order: the user's own key, the keyring's (verified first, then most recently seen), and
unless `local === true` the address's Web Key Directory (HTTPS only, through the guarded outbound fetch; a
key found there is saved to the keyring with source `wkd`). Answers `{ results: { [email]: { source, keys,
error? } } }` keyed by the lowercase address, and also by the address as sent when it differs.
`error: true` means the directory could not be asked, not that there is no key. At most 120 directory
lookups per user per 10 minutes (`429 rate_limited` with `Retry-After`).
What a directory answered is remembered per user, so the speed of an answer says nothing of the other users.

## What a good signature covers

A client says that a signature is good only when it covers everything the reader is shown. When it covers a part
only, or when the source can be read in two ways, the client says "partly signed" and does not check it further.
The web does this in `apps/web/src/pgp/mime.ts` (tests: `apps/web/src/pgp/coverage.test.ts`).

- **PGP/MIME (RFC 3156).** The root is `multipart/signed` with `protocol="application/pgp-signature"` and exactly two
  parts: the signed one, and one of type `application/pgp-signature` that holds the armored signature and nothing else.
  Each delimiter is alone on its line, nothing starts like it elsewhere, and none follows the closing one. The text
  before the first delimiter and after the last one is shown by nobody and does not count.
- **One reading.** The root and the signature part have one `Content-Type` and at most one
  `Content-Transfer-Encoding`; the root has one `boundary`, written as RFC 2046 says; every header line is one.
- **Below another part.** A signed part inside a `multipart/mixed` (the footer of a mailing list) is partly signed. A
  mail forwarded inside a signed one is covered by the outer signature. A signed mail forwarded as a file says nothing
  about the mail that carries it.
- **Inline.** The root is `text/plain`, and the signed block is its whole text. The headers of the signature's armor
  (`Comment:`, `Version:`) are not signed: when there are any, the signed text is shown in place of the body.
- **Encrypted.** Only the decrypted content is shown. The signature of the OpenPGP message covers all of it; without
  one, the rules above apply to the decrypted entity.

The Subject, the date and the other headers of a mail are outside of every signature.
