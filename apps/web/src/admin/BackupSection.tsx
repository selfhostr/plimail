import { ApiError } from '@plimail/client';
import { BackupRestoreRefusal } from '@plimail/contract';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { load, RestoreScreen } from '../app/lazy.ts';
import { holdForRestore, RestoreRefused } from '../app/restoring.ts';
import { formatDate } from '../i18n/core.ts';
import { Toggle } from '../settings/Controls.tsx';
import {
  ConfirmDialog,
  ErrorText,
  Field,
  FormDialog,
  Group,
  Groups,
  kit,
  List,
  Loading,
  Note,
  PrimaryButton,
  Row,
  Status,
  TextButton,
} from '../settings/kit/Kit.tsx';
import { k } from '../settings/kit/strings.ts';
import { PasskeyConfirm } from '../settings/security/PasskeyConfirm.tsx';
import s from './Admin.module.css';
import { executeRestore, isRefusal, planRestore, type RestorePlan } from './backupApi.ts';
import { tooNewText } from './person/identity.tsx';
import {
  errorText,
  isForbidden,
  useBackupCheck,
  useBackupConfirm,
  useBackupPrepare,
  useBackupReauth,
} from './queries.ts';
import { Setting, TextInput } from './Setting.tsx';
import { ad, bytes, dayTime } from './strings.ts';

const b = ad.backup;
const PASSPHRASE_MIN = 12;

type Over = NonNullable<RestorePlan['warnings'][number]['over']>;

const overText = (o: Over): string =>
  b.overLimit(o.what === 'content', bytes(o.size), bytes(o.max), `BACKUP_MAX_BYTES=${o.setting}`);

/** The server's `code` in the page's words, else its own message, else the generic sentence. */
export function backupError(err: unknown): string {
  if (err instanceof ApiError) {
    const refusal = BackupRestoreRefusal.safeParse(err.body);
    if (refusal.success && refusal.data.over) return overText(refusal.data.over);
    if (err.code === 'nobody_back')
      return b.nobodyBack(refusal.data?.items?.slice(0, NAMED_MAX).join(', ') ?? '');
    if (err.code && b.errors[err.code]) return b.errors[err.code] as string;
    return errorText(err);
  }
  return k.saveError;
}

const clock = (iso: string) => formatDate(iso, { hour: '2-digit', minute: '2-digit' });

// ── 1. Confirming who is asking ─────────────────────────────────────────────

/** The password or the code of who is asking, before the first of the two forms opens. */
function Confirm({ kind, onClose }: { kind: string; onClose: () => void }) {
  const confirm = useBackupConfirm();
  const [secret, setSecret] = useState('');
  const totp = kind === 'totp';
  return (
    <FormDialog
      open
      title={b.confirmTitle}
      submitLabel={b.confirm}
      pending={confirm.isPending}
      canSubmit={secret.trim() !== ''}
      error={confirm.error ? backupError(confirm.error) : null}
      onSubmit={() =>
        confirm.mutate(totp ? { totpCode: secret.trim() } : { password: secret }, { onSuccess: onClose })
      }
      onClose={onClose}
      // Its success refreshes the state the page reads.
      extraAction={<PasskeyConfirm onDone={onClose} />}
    >
      <Field
        label={totp ? b.totp : b.password}
        type={totp ? 'text' : 'password'}
        value={secret}
        onChange={setSecret}
        autoComplete={totp ? 'one-time-code' : 'current-password'}
        {...(totp && { inputMode: 'numeric' as const })}
        autoFocus
      />
    </FormDialog>
  );
}

// ── 2. Download ─────────────────────────────────────────────────────────────

/**
 * What an admin knows by name, from the record kinds of an archive and the tables of the server. The other parts
 * (aliases, group members, attachment chunks...) go with these and are not listed.
 */
const KINDS: Record<string, string> = {
  user: 'users',
  account: 'accounts',
  email_accounts: 'accounts',
  rule: 'rules',
  inbox_rules: 'rules',
  systemSetting: 'system',
  system_settings: 'system',
  signature: 'signatures',
  calendar: 'calendars',
  calendarEvent: 'events',
  calendar_events: 'events',
  calendarShare: 'shares',
  calendar_shares: 'shares',
  contact: 'contacts',
  pgpKey: 'pgp',
  pgp_keys: 'pgp',
  scheduledMessage: 'scheduled',
  scheduled_messages: 'scheduled',
  snoozedMessage: 'snoozed',
  snoozed_messages: 'snoozed',
  chatConversation: 'conversations',
  chat_conversations: 'conversations',
  chatMessage: 'messages',
  chat_messages: 'messages',
  chatFile: 'chatFiles',
  chat_attachments: 'chatFiles',
};
const kindLabel = (kind: string): string | undefined => b.kinds[KINDS[kind] ?? kind];

/** The counts with a name, as [label, number]; none at zero. */
const labelled = (counts: Record<string, number>): [string, number][] =>
  Object.entries(counts).flatMap(([kind, n]) => {
    const label = kindLabel(kind);
    return label && n > 0 ? [[label, n]] : [];
  });

/** « Utilisateurs 3, Comptes mail 5 ». */
const countsText = (counts: Record<string, number>): string =>
  labelled(counts)
    .map(([label, n]) => `${label} ${n}`)
    .join(', ');

/** As many names as a warning spells out; the rest is counted. */
const NAMED_MAX = 20;

type Warning = RestorePlan['warnings'][number];

function warningText(w: Warning): string {
  if (w.over) return overText(w.over);
  const text = b.warnings[w.code];
  if (!text) return w.message;
  if (!w.items?.length) return text;
  return b.named(text, w.items.slice(0, NAMED_MAX).join(', '), w.items.length - NAMED_MAX);
}

function Warnings({ list, offerWithout }: { list: readonly Warning[]; offerWithout?: boolean }) {
  if (list.length === 0) return null;
  return (
    <ul className={s.warnings}>
      {list.map((w) => (
        <li key={w.code}>
          {warningText(w)}
          {offerWithout && w.over && ` ${b.orWithoutChatFiles}`}
        </li>
      ))}
    </ul>
  );
}

function Export() {
  const prepare = useBackupPrepare();
  const check = useBackupCheck().data;
  const [secrets, setSecrets] = useState(true);
  const [chatFiles, setChatFiles] = useState(true);
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [tried, setTried] = useState(false);
  const short = [...pass].length < PASSPHRASE_MIN;
  const passError = tried && short ? b.tooShort : null;
  const againError = tried && !short && again !== pass ? b.mismatch : null;
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    setTried(true);
    if (short || again !== pass) return;
    prepare.mutate({ includeSecrets: secrets, includeChatFiles: chatFiles, passphrase: pass });
  };
  const ready = prepare.data;
  // Without passwords and keys the files of the private messages stay out too.
  const files = (secrets ? check?.chatFiles : check?.channelFiles)?.bytes ?? 0;
  const max = check?.maxBytes ?? 0;
  const over = max > 0 && files > max;
  const filesHint = !chatFiles
    ? b.chatFilesHint
    : files > 0 && max > 0 && !over
      ? b.chatFilesSize(bytes(files), bytes(max))
      : undefined;
  return (
    <>
      <form className={s.rows} onSubmit={submit} noValidate aria-label={b.exportTitle}>
        <Setting label={b.secrets} hint={secrets ? undefined : b.secretsHint}>
          {(aria) => <Toggle {...aria} checked={secrets} onChange={setSecrets} />}
        </Setting>
        <Setting
          label={b.chatFiles}
          hint={filesHint}
          error={chatFiles && over ? b.chatFilesOver(bytes(files), bytes(max)) : null}
        >
          {(aria) => <Toggle {...aria} checked={chatFiles} onChange={setChatFiles} />}
        </Setting>
        <Note>{secrets ? b.chatInside : b.chatChannelsInside}</Note>
        <Setting label={b.passphrase} hint={b.passphraseHint} error={passError}>
          {(aria) => (
            <TextInput
              {...aria}
              type="password"
              value={pass}
              onChange={setPass}
              placeholder={b.passphraseMin}
              autoComplete="new-password"
            />
          )}
        </Setting>
        <Setting label={b.passphraseAgain} error={againError}>
          {(aria) => (
            <TextInput
              {...aria}
              type="password"
              value={again}
              onChange={setAgain}
              autoComplete="new-password"
            />
          )}
        </Setting>
        <div className={s.actions}>
          <PrimaryButton type="submit" isDisabled={prepare.isPending}>
            {prepare.isPending ? k.pending : b.prepare}
          </PrimaryButton>
        </div>
        {prepare.error && <ErrorText>{backupError(prepare.error)}</ErrorText>}
      </form>
      {ready && (
        <div className={s.rows} role="status">
          <Row
            label={b.ready}
            hint={`${b.readyHint(bytes(ready.size), 10)} ${ready.includesSecrets ? b.withSecrets : b.withoutSecrets}.`}
          >
            <a
              className={kit.textBtn}
              href={`/api/admin/backup?token=${encodeURIComponent(ready.token)}`}
              download={ready.filename}
            >
              {b.download}
            </a>
          </Row>
          <Note>{`${b.contents} : ${countsText(ready.counts)}`}</Note>
          <Warnings
            list={ready.warnings}
            offerWithout={prepare.variables?.includeChatFiles && (ready.counts.chatFile ?? 0) > 0}
          />
        </div>
      )}
    </>
  );
}

// ── 3. Restore ──────────────────────────────────────────────────────────────

function Counts({ counts, empty }: { counts: Record<string, number>; empty: string }) {
  const rows = labelled(counts);
  if (rows.length === 0) return <Note>{empty}</Note>;
  return (
    <List label={b.toRestore}>
      {rows.map(([label, n]) => (
        <li key={label}>
          <Row label={label}>
            <span>{n}</span>
          </Row>
        </li>
      ))}
    </List>
  );
}

/** Said in red, and again where the restore is confirmed: what is lost for good, and an account that becomes another's. */
const GRAVE = [
  'accounts_renamed',
  'accounts_renamed_apart',
  'chat_deleted',
  'chat_goes_back',
  'chat_files_lost',
  'chat_teams_go_back',
  'chat_team_files_lost',
  'chat_private_lost',
  'chat_private_some_lost',
];
/** What becomes of the private messages when nothing is lost: said at the same places, without alarm. */
const CHAT_PRIVATE = ['chat_private_kept', 'chat_private_absent'];
/** The warnings shown apart from the list. */
const ALONE = [...GRAVE, ...CHAT_PRIVATE, 'only_you'];

type Attempt = { file: File; pass: string; error: string };
/** The restore the server refused: the page comes back with its file, its passphrase and why. */
let refused: Attempt | null = null;

function Restore({ last }: { last: Attempt | null }) {
  const [file, setFile] = useState<File | null>(last?.file ?? null);
  const [pass, setPass] = useState(last?.pass ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!last || !input.current || typeof DataTransfer === 'undefined') return;
    const files = new DataTransfer();
    files.items.add(last.file);
    input.current.files = files.files;
    input.current.scrollIntoView?.({ block: 'center' });
  }, [last]);
  const [analysing, setAnalysing] = useState(false);
  const [plan, setPlan] = useState<RestorePlan | null>(null);
  const [error, setError] = useState<string | null>(last?.error ?? null);
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  const [running, setRunning] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const c = b.restoreConfirm;

  // Another file or passphrase is another plan: the preview and the confirmation are dropped.
  const reset = () => {
    setPlan(null);
    setError(null);
  };

  const analyse = async (ev: FormEvent) => {
    ev.preventDefault();
    if (!file) return;
    reset();
    setAnalysing(true);
    try {
      setPlan(await planRestore(file, pass));
    } catch (err) {
      setError(backupError(err));
    } finally {
      setAnalysing(false);
    }
  };

  const run = async () => {
    if (!file || !plan) return;
    setRunning(true);
    setDialogError(null);
    try {
      // Its code first: from there on nothing is asked of the server but the restore.
      await load(RestoreScreen);
    } catch (err) {
      setDialogError(backupError(err));
      setRunning(false);
      return;
    }
    // This page goes away with the rest of the app until the end (app/restoring.ts).
    await holdForRestore(async (progress) => {
      try {
        return await executeRestore(file, pass, plan, (kind, rows) => {
          const label = kindLabel(kind);
          if (label) progress(b.progress(label, rows));
        });
      } catch (err) {
        if (!isRefusal(err)) throw err;
        refused = { file, pass, error: backupError(err) };
        throw new RestoreRefused();
      }
    }).catch((err: unknown) => {
      if (!(err instanceof RestoreRefused)) throw err;
    });
  };

  // Nothing brings it back: apart from the other warnings, and said again where the restore is confirmed.
  const grave = (plan?.warnings ?? [])
    .filter((w) => GRAVE.includes(w.code))
    .map((w) => <ErrorText key={w.code}>{warningText(w)}</ErrorText>);
  const chatPrivate = (plan?.warnings ?? [])
    .filter((w) => CHAT_PRIVATE.includes(w.code))
    .map((w) => <Note key={w.code}>{warningText(w)}</Note>);
  const onlyYou = plan?.warnings.find((w) => w.code === 'only_you');
  // The admin who restores is one of them.
  const others = plan?.needsWipeConfirm ? Math.max(1, (plan.existing.users ?? 0) - 1) : 0;
  return (
    <>
      <form className={s.rows} onSubmit={analyse} aria-label={b.restoreTitle}>
        <Setting label={b.file}>
          {(aria) => (
            <input
              {...aria}
              ref={input}
              type="file"
              className={s.file}
              accept=".gz,.tgz,application/gzip,application/x-gzip"
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                reset();
              }}
            />
          )}
        </Setting>
        <Setting label={b.passphrase}>
          {(aria) => (
            <TextInput
              {...aria}
              aria-label={b.restorePassphrase}
              type="password"
              value={pass}
              onChange={(v) => {
                setPass(v);
                reset();
              }}
              autoComplete="off"
            />
          )}
        </Setting>
        <div className={s.actions}>
          <PrimaryButton type="submit" isDisabled={!file || analysing}>
            {analysing ? b.analysing : b.analyse}
          </PrimaryButton>
        </div>
        {error && <ErrorText>{error}</ErrorText>}
      </form>

      {plan && (
        <div className={s.rows}>
          <h3 className={s.sub}>{b.previewTitle}</h3>
          <Note>{b.previewHint}</Note>
          {grave}
          {chatPrivate}
          {onlyYou && <ErrorText>{warningText(onlyYou)}</ErrorText>}
          <Row
            label={b.createdAt}
            hint={`${dayTime(plan.createdAt)} (${plan.app.name} ${plan.app.version})`}
          />
          <Row label={b.includesSecrets}>
            <Status tone={plan.includesSecrets ? 'ok' : 'warn'}>
              {plan.includesSecrets ? b.withSecrets : b.withoutSecrets}
            </Status>
          </Row>
          <h3 className={s.sub}>{b.toRestore}</h3>
          <Counts counts={plan.counts} empty={b.nothingToRemove} />
          <h3 className={s.sub}>{b.toRemove}</h3>
          <Counts counts={plan.existing} empty={b.nothingToRemove} />
          <Warnings list={plan.warnings.filter((w) => !ALONE.includes(w.code))} />
          <Note>{plan.staysSignedIn ? b.staysSignedIn : b.signsOut}</Note>
          {!plan.alreadyRestored && <Note>{b.slow}</Note>}
          {plan.alreadyRestored && <Note>{b.alreadyRestored}</Note>}
          <div className={s.actions}>
            <TextButton danger onPress={() => setAsking(true)} isDisabled={plan.alreadyRestored}>
              {b.restore}
            </TextButton>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={asking}
        title={c.title}
        body={others > 0 ? c.bodyWipe(others) : c.body}
        confirmLabel={c.action}
        pending={running}
        canConfirm={typed === c.word}
        error={dialogError}
        onCancel={() => {
          setAsking(false);
          setTyped('');
          setDialogError(null);
        }}
        onConfirm={run}
      >
        {grave}
        {chatPrivate}
        <Field label={c.typeLabel} value={typed} onChange={setTyped} autoComplete="off" />
      </ConfirmDialog>
    </>
  );
}

// ── The page ────────────────────────────────────────────────────────────────

export function BackupSection({ onForbidden }: { onForbidden: () => void }) {
  const reauth = useBackupReauth();
  const [last] = useState(() => refused);
  useEffect(() => {
    refused = null;
  }, []);
  const { refetch } = reauth;
  useEffect(() => {
    if (isForbidden(reauth.error)) onForbidden();
  }, [reauth.error, onForbidden]);

  // The confirmation lapses after 5 minutes: ask the server again then, so the forms lock themselves.
  const until = reauth.data?.confirmedUntil ?? null;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!until) return;
    const left = Date.parse(until) - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => {
      setNow(Date.now());
      void refetch();
    }, left + 500);
    return () => clearTimeout(timer);
  }, [until, refetch]);
  const confirmed = !!until && Date.parse(until) > now;
  const [asking, setAsking] = useState(false);

  if (reauth.isPending) return <Loading />;
  if (reauth.isError) return isForbidden(reauth.error) ? null : <ErrorText>{k.loadError}</ErrorText>;
  const { reauth: kind, newUntil } = reauth.data;
  // This account cannot confirm who it is, or not yet (set less than an hour ago, with the hour it can): why, instead
  // of a dialog that would lead nowhere.
  const tooNew = newUntil && (kind === 'totp' || kind === 'password') ? tooNewText(kind, newUntil) : null;
  const why = confirmed ? null : kind === 'totpSetup' ? b.totpSetup : kind === 'oidc' ? b.oidc : tooNew;
  return (
    <Groups>
      <Group title={b.exportTitle}>
        {confirmed ? (
          <Export />
        ) : (
          <Row label={b.exportRow} hint={b.exportInfo}>
            <TextButton isDisabled={!!why} onPress={() => setAsking(true)}>
              {b.exportStart}
            </TextButton>
          </Row>
        )}
        {why && <Note>{why}</Note>}
        {why && kind !== 'oidc' && (
          <div className={s.passkey}>
            <PasskeyConfirm onDone={() => setAsking(false)} />
          </div>
        )}
      </Group>
      <Group title={b.restoreTitle}>
        {!confirmed && last && <ErrorText>{last.error}</ErrorText>}
        {confirmed ? (
          <Restore last={last} />
        ) : (
          <Row label={b.restoreRow} hint={b.restoreInfo}>
            <TextButton danger isDisabled={!!why} onPress={() => setAsking(true)}>
              {b.restoreStart}
            </TextButton>
          </Row>
        )}
      </Group>
      {asking && <Confirm kind={kind} onClose={() => setAsking(false)} />}
    </Groups>
  );
}
