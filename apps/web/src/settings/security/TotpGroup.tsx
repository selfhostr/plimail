import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { ConfirmDialog, Field, FormDialog, Row, Status, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { isMissing, statusOf } from './errors.ts';
import { InfoDialog } from './InfoDialog.tsx';
import { PasskeyConfirm } from './PasskeyConfirm.tsx';
import { CopyButton, RecoveryCodesView } from './RecoveryCodes.tsx';
import s from './Security.module.css';
import { sec } from './strings.ts';

const t = sec.totp;
const r = sec.recovery;

function enableError(err: unknown): string {
  if (statusOf(err) === 429) return t.tooMany;
  // Wrong, or needed again: a passkey confirms for a few minutes only.
  if (statusOf(err) === 403) return t.wrongPassword;
  if (statusOf(err) === 400 && err instanceof Error && /expired|No pending/i.test(err.message)) {
    return t.expired;
  }
  if (statusOf(err) === 400) return t.wrongCode;
  return t.enableError;
}

function SetupDialog({ onClose, onDone }: { onClose: () => void; onDone: (codes: string[]) => void }) {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  /** A passkey stood in for the password. */
  const [confirmed, setConfirmed] = useState(false);
  const finished = useRef(false);
  // The secret is shown once and must not come back from a cache or a refetch.
  const setup = useQuery({
    queryKey: ['totp.setup'],
    queryFn: ({ signal }) => api.call(route('totp.setup'), {}, { signal }),
    gcTime: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchOnReconnect: false,
  });
  const enable = useMutation({
    mutationFn: () =>
      api.call(route('totp.enable'), { body: { code: code.trim(), ...(password && { password }) } }),
    onError: (err) => {
      if (statusOf(err) === 403) setConfirmed(false);
    },
    onSuccess: (data) => {
      finished.current = true;
      onDone(data.recoveryCodes);
    },
  });
  const close = () => {
    if (!finished.current && setup.data) api.call(route('totp.cancel')).catch(() => {});
    onClose();
  };
  const qr = setup.data?.qrCode.startsWith('data:image/') ? setup.data.qrCode : null;
  return (
    <FormDialog
      open
      title={t.setupTitle}
      intro={t.setupIntro}
      submitLabel={t.setupSubmit}
      pending={enable.isPending}
      canSubmit={!!setup.data && code.trim() !== '' && (confirmed || password !== '')}
      error={setup.isError ? t.setupError : enable.isError ? enableError(enable.error) : null}
      onSubmit={() => enable.mutate()}
      onClose={close}
      extraAction={setup.data && !confirmed && <PasskeyConfirm onDone={() => setConfirmed(true)} />}
    >
      {setup.data && (
        <>
          {qr && <img className={s.qr} src={qr} alt={t.qrAlt} />}
          <div className={s.stack}>
            <span>{t.secretLabel}</span>
            <div className={s.secret}>
              <code className={s.secretValue}>{setup.data.secret}</code>
              <CopyButton text={setup.data.secret} label={t.copySecret} />
            </div>
          </div>
          <Field
            label={t.code}
            value={code}
            onChange={setCode}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
          />
          {!confirmed && (
            <Field
              label={t.passwordLabel}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={setPassword}
            />
          )}
        </>
      )}
    </FormDialog>
  );
}

function DisableDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const disable = useMutation({
    mutationFn: () => api.call(route('totp.disable'), { body: { password, code: code.trim() } }),
    onSuccess: onDone,
  });
  const status = statusOf(disable.error);
  const wrongCode = status === 403 && disable.error instanceof Error && /code/i.test(disable.error.message);
  return (
    <ConfirmDialog
      open
      title={t.disableTitle}
      body={t.disableBody}
      confirmLabel={t.disableConfirm}
      pending={disable.isPending}
      canConfirm={password !== '' && code.trim() !== ''}
      error={
        !disable.isError
          ? null
          : wrongCode
            ? t.wrongDisableCode
            : status === 403
              ? t.wrongPassword
              : status === 429
                ? t.tooMany
                : status === 400 && /password/i.test(String((disable.error as Error).message))
                  ? t.noPassword
                  : t.disableError
      }
      onConfirm={() => disable.mutate()}
      onCancel={onClose}
    >
      <Field
        label={t.passwordLabel}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        autoFocus
      />
      <Field label={t.disableCodeLabel} value={code} onChange={setCode} autoComplete="one-time-code" />
    </ConfirmDialog>
  );
}

/** The new set, shown this once; closing it is the user saying the codes are kept. */
function CodesDialog({ codes, onDone }: { codes: readonly string[]; onDone: () => void }) {
  return (
    <InfoDialog title={r.shownTitle} intro={r.shownIntro} doneLabel={r.done} onDone={onDone}>
      <RecoveryCodesView codes={codes} />
    </InfoDialog>
  );
}

function RecoveryDialog({ onClose, onCodes }: { onClose: () => void; onCodes: (codes: string[]) => void }) {
  const [password, setPassword] = useState('');
  const generate = useMutation({
    mutationFn: () => api.call(route('totp.recoveryCodes'), { body: { password } }),
    onSuccess: (data) => onCodes(data.codes),
  });
  const status = statusOf(generate.error);
  return (
    <FormDialog
      open
      title={r.title}
      intro={r.intro}
      submitLabel={r.submit}
      pending={generate.isPending}
      canSubmit={password !== ''}
      error={
        !generate.isError
          ? null
          : isMissing(generate.error)
            ? k.unavailable
            : status === 403
              ? t.wrongPassword
              : status === 429
                ? t.tooMany
                : r.error
      }
      onSubmit={() => generate.mutate()}
      onClose={onClose}
    >
      <Field
        label={t.passwordLabel}
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        autoFocus
      />
    </FormDialog>
  );
}

export function TotpRows({ enabled }: { enabled: boolean }) {
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<'setup' | 'disable' | 'recovery' | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const status = useQuery({
    queryKey: ['totp.recoveryCodesStatus'],
    queryFn: ({ signal }) => api.call(route('totp.recoveryCodesStatus'), {}, { signal }),
    enabled,
  });
  const close = () => setDialog(null);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['auth.me'] });
    void queryClient.invalidateQueries({ queryKey: ['totp.recoveryCodesStatus'] });
  };
  const shown = (list: string[]) => {
    setDialog(null);
    setCodes(list);
    refresh();
  };
  const left = status.data?.remaining;
  return (
    <>
      <Row label={t.label}>
        <Status tone={enabled ? 'ok' : 'muted'} text>
          {enabled ? t.on : t.off}
        </Status>
        {enabled ? (
          <TextButton danger onPress={() => setDialog('disable')}>
            {t.disable}
          </TextButton>
        ) : (
          <TextButton onPress={() => setDialog('setup')}>{t.enable}</TextButton>
        )}
      </Row>
      {enabled && (
        <Row label={r.label}>
          {left !== undefined && (
            <Status tone={left === 0 ? 'bad' : left > 2 ? 'ok' : 'warn'} text>
              {r.remaining(left)}
            </Status>
          )}
          <TextButton onPress={() => setDialog('recovery')}>{r.generate}</TextButton>
        </Row>
      )}
      {dialog === 'setup' && <SetupDialog onClose={close} onDone={shown} />}
      {dialog === 'disable' && (
        <DisableDialog
          onClose={close}
          onDone={() => {
            setDialog(null);
            refresh();
          }}
        />
      )}
      {dialog === 'recovery' && <RecoveryDialog onClose={close} onCodes={shown} />}
      {codes && <CodesDialog codes={codes} onDone={() => setCodes(null)} />}
    </>
  );
}
