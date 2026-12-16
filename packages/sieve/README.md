# @plimail/sieve

ManageSieve client (RFC 5804) and Plimail's own Sieve script (rules and out-of-office reply). No routes.

```ts
await withManageSieve({ host, port: 4190, user, pass, policy, skipTlsVerify }, async (s) => {
  const now = await readFilters(s); // { status, filters, active, placement, canInclude }
  const checked = validateFilters(body); // { ok: true, value } | { ok: false, error, index }
  await saveFilters(s, checked.value, { force }); // { placement: 'active' | 'included', active }
});
```

- Session: `capabilities` (`implementation`, `sieve` extensions, `sasl`, ...), `listScripts()` → `{ name, active }[]`,
  `getScript`, `checkScript` (only when `canCheckScript`: the server announces VERSION, RFC 5804), `putScript`, `setActive`, `deleteScript`, `renameScript`, `haveSpace`, `noop`, `logout`.
  `openManageSieve(opts)` returns a session to `close()` yourself.
- TLS: STARTTLS by default, `tls: 'implicit'` otherwise. `policy` is the IMAP `HostPolicy`: plain text and skipped
  certificate checks need `allowInsecureTls`, private addresses `allowPrivateHosts`. The password is sent only over TLS.
- `SieveError.code`: those in `UNAVAILABLE_CODES` mean `{ supported: false, reason }`; also `auth_failed`, `rejected`
  (with `serverCode` such as `NONEXISTENT`, `ACTIVE`, `QUOTA/MAXSIZE`) and `invalid_argument` (nothing was sent).
- Rules (`SieveRule`): conditions on `from`, `to`, `recipient` (To or Cc), `subject` or a named `header`, operators
  `contains`, `not_contains`, `equals`, `starts_with`, `ends_with`; actions `fileinto`, `addflag`, `discard`,
  `redirect` (`copy`); `stop` (written `return` when the server has `include`, so an including script still runs
  after it, RFC 6609 3.2; `fileinto :create` when it has `mailbox`). Plus one `Vacation`. `fromInboxRule` converts a Plimail inbox rule (and says what it
  cannot carry), `fromFilterRules` / `toFilterRules` the rules of the existing Server filters screen.
- Plimail writes only the script `plimail` (`generateScript`); `readScript` parses it back and regenerates it to tell
  `managed` from `edited` (hand edit: `saveFilters` throws `managed_edited` unless `force`). `legacy` is the old
  backend's format (`legacyRules`), replaced on save.
- A user's script is never rewritten: when it is active, `saveFilters` adds `require "include"; include :personal
  "plimail";` after its `require`s (RFC 6609), and nothing else. Without `include` on the server it throws
  `SieveScriptError('active_conflict')` with `active`, before writing anything. With no active script, `plimail`
  is activated. Other `SieveScriptError` codes: `extension_missing` (`missing`), `no_trash`, `invalid` (a rule
  redirects more often than the server's `maxRedirects`). HAVESPACE is asked first, so a full quota writes nothing.
- Callers: one session per account at a time, and no retry with the same password soon after `auth_failed` (fail2ban).
- Lab: `pnpm --filter @plimail/sieve test:lab` (Dovecot Pigeonhole: ManageSieve 4190, LMTP 2424, Sieve on u1..u3 and u5).
