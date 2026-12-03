import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { ConfirmDialog, Field, FormDialog, Group, Row, Status, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { codeOf, isMissing, statusOf } from './errors.ts';
import { InfoDialog } from './InfoDialog.tsx';
import { CopyButton, RecoveryCodesView } from './RecoveryCodes.tsx';
import s from './Security.module.css';
import { sec } from './strings.ts';

const t = sec.totp;
const r = sec.recovery;

/**
 * The re-authentication every second-factor change asks for (specs/api/auth.md#second-factor-changes): the
 * password, and while TOTP is on, a current code or a recovery code. Null when the error is something else.
 */
function confirmError(err: unknown, hasPassword: boolean): string | null {
  if (statusOf(err) === 429) return t.tooMany;
  switch (codeOf(err)) {
    case 'reauth_required':
      return hasPassword ? t.passwordRequired : t.reauthSso;
    case 'wrong_password':
      return t.wrongPassword;
    case 'code_required':
      return t.codeRequired;
    case 'wrong_code':
      return t.wrongCurrentCode;
    case 'no_password':
      return t.noPassword;
    case 'totp_unreadable':
      return t.unreadable;
    default:
      return null;
  }
}

function enableError(err: unknown, hasPassword: boolean): string {
  const confirm = confirmError(err, hasPassword);
  if (confirm) return confirm;
  if (statusOf(err) === 400 && err instanceof Error && /expired|No pending/i.test(err.message)) {
    return t.expired;
  }
  if (statusOf(err) === 400) return t.wrongCode;
  return t.enableError;
}

function SetupDialog({
  hasPassword,
  onClose,
  onDone,
}: {
  hasPassword: boolean;
  onClose: () => void;
  onDone: (codes: string[]) => void;
}) {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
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
      api.call(route('totp.enable'), {
        body: { code: code.trim(), ...(hasPassword ? { password } : {}) },
      }),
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
      canSubmit={!!setup.data && code.trim() !== '' && (!hasPassword || password !== '')}
      error={setup.isError ? t.setupError : enable.isError ? enableError(enable.error, hasPassword) : null}
      onSubmit={() => enable.mutate()}
      onClose={close}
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
          {hasPassword && (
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
  return (
    <ConfirmDialog
      open
      title={t.disableTitle}
      body={t.disableBody}
      confirmLabel={t.disableConfirm}
      pending={disable.isPending}
      canConfirm={password !== '' && code.trim() !== ''}
      error={!disable.isError ? null : (confirmError(disable.error, true) ?? t.disableError)}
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

function RecoveryDialog({
  hasPassword,
  onClose,
  onCodes,
}: {
  hasPassword: boolean;
  onClose: () => void;
  onCodes: (codes: string[]) => void;
}) {
  const [password, setPassword] = useState('');
  const [currentCode, setCurrentCode] = useState('');
  const generate = useMutation({
    mutationFn: () =>
      api.call(route('totp.recoveryCodes'), {
        body: { ...(hasPassword ? { password } : {}), currentCode: currentCode.trim() },
      }),
    onSuccess: (data) => onCodes(data.codes),
  });
  return (
    <FormDialog
      open
      title={r.title}
      intro={r.intro}
      submitLabel={r.submit}
      pending={generate.isPending}
      canSubmit={(!hasPassword || password !== '') && currentCode.trim() !== ''}
      error={
        !generate.isError
          ? null
          : isMissing(generate.error)
            ? k.unavailable
            : (confirmError(generate.error, hasPassword) ?? r.error)
      }
      onSubmit={() => generate.mutate()}
      onClose={onClose}
    >
      {hasPassword && (
        <Field
          label={t.passwordLabel}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
          autoFocus
        />
      )}
      <Field
        label={t.disableCodeLabel}
        value={currentCode}
        onChange={setCurrentCode}
        autoComplete="one-time-code"
      />
    </FormDialog>
  );
}

export function TotpGroup({ enabled, hasPassword }: { enabled: boolean; hasPassword: boolean }) {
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
  return (
    <Group title={t.title}>
      <Row label={t.label} info={enabled ? undefined : t.infoOff}>
        <Status tone={enabled ? 'ok' : 'muted'}>{enabled ? t.on : t.off}</Status>
        {enabled ? (
          <TextButton danger onPress={() => setDialog('disable')}>
            {t.disable}
          </TextButton>
        ) : (
          <TextButton onPress={() => setDialog('setup')}>{t.enable}</TextButton>
        )}
      </Row>
      {enabled && (
        <Row label={r.label} info={r.info}>
          {status.data && (
            <Status tone={status.data.remaining > 2 ? 'muted' : 'warn'}>
              {r.remaining(status.data.remaining)}
            </Status>
          )}
          <TextButton onPress={() => setDialog('recovery')}>{r.generate}</TextButton>
        </Row>
      )}
      {dialog === 'setup' && <SetupDialog hasPassword={hasPassword} onClose={close} onDone={shown} />}
      {dialog === 'disable' && (
        <DisableDialog
          onClose={close}
          onDone={() => {
            setDialog(null);
            refresh();
          }}
        />
      )}
      {dialog === 'recovery' && <RecoveryDialog hasPassword={hasPassword} onClose={close} onCodes={shown} />}
      {codes && <CodesDialog codes={codes} onDone={() => setCodes(null)} />}
    </Group>
  );
}
