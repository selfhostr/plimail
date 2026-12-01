# @plimail/sieve

ManageSieve client (RFC 5804) and Plimail's section of a Sieve script (rules and out-of-office reply). No routes.

```ts
await withManageSieve({ host, port: 4190, user, pass, policy, skipTlsVerify }, async (s) => {
  const read = readManaged(current); // current: getScript('plimail'), or null on NONEXISTENT
  const rules = validateRules(body.rules); // { ok: true, value } | { ok: false, error, index }
  const next = writeManaged(current, state, { extensions: s.capabilities.sieve, trashFolder, force });
  await s.checkScript(next); // { warnings } or SieveError 'rejected', the server's error as message
  await s.putScript('plimail', next);
  await s.setActive('plimail'); // null deactivates
});
```

- Session: `capabilities` (`implementation`, `sieve` extensions, `sasl`, ...), `listScripts()` → `{ name, active }[]`,
  `getScript`, `checkScript`, `putScript`, `setActive`, `deleteScript`, `renameScript`, `haveSpace`, `noop`, `logout`.
  `openManageSieve(opts)` returns a session to `close()` yourself.
- TLS: STARTTLS by default, `tls: 'implicit'` otherwise. `policy` is the IMAP `HostPolicy`: plain text and skipped
  certificate checks need `allowInsecureTls`, private addresses `allowPrivateHosts`. The password is sent only over TLS.
- `SieveError.code`: those in `UNAVAILABLE_CODES` (unreachable, timeout, host_refused, no_starttls, tls_failed,
  no_plain, closed, protocol) mean `{ supported: false, reason }`; also `auth_failed`, `rejected` (with `serverCode`
  such as `NONEXISTENT`, `ACTIVE`, `QUOTA/MAXSIZE`) and `invalid_argument` (nothing was sent).
- `readManaged().status`: `absent`, `managed`, `edited` (changed by hand: `writeManaged` throws
  `SieveScriptError('managed_edited')` unless `force`, the old 409 `plimail_edited`), `legacy` (the old backend's
  whole-script format, replaced whole), `broken` (BEGIN without END, always refused). `extension_missing` and
  `no_trash` are the other `SieveScriptError` codes (400).
- Only the `# BEGIN PLIMAIL` … `# END PLIMAIL` section is rewritten; everything else is kept byte for byte.
- Callers: one session per account at a time, and no retry with the same password soon after `auth_failed` (fail2ban).
- Lab: `pnpm --filter @plimail/sieve test:lab` (Dovecot Pigeonhole on port 4190, no STARTTLS).
