import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { ConfirmDialog, Field, FormDialog, Group, Row, Status, TextButton } from '../kit/Kit.tsx';
import { k } from '../kit/strings.ts';
import { isMissing, statusOf } from './errors.ts';
import { InfoDialog } from './InfoDialog.tsx';
import { recoveryCodesRoute } from './proposedRoutes.ts';
import s from './Security.module.css';
import { sec } from './strings.ts';

const t = sec.totp;
const r = sec.recovery;

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <TextButton
      onPress={async () => {
        setCopied(await copy(text));
      }}
    >
      {copied ? t.copied : label}
    </TextButton>
  );
}

function enableError(err: unknown): string {
  if (statusOf(err) === 429) return t.tooMany;
  if (statusOf(err) === 400 && err instanceof Error && /expired|No pending/i.test(err.message)) {
    return t.expired;
  }
  if (statusOf(err) === 400) return t.wrongCode;
  return t.enableError;
}

function SetupDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState('');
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
    mutationFn: () => api.call(route('totp.enable'), { body: { code: code.trim() } }),
    onSuccess: () => {
      finished.current = true;
      onDone();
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
      canSubmit={!!setup.data && code.trim() !== ''}
      error={setup.isError ? t.setupError : enable.isError ? enableError(enable.error) : null}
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
        </>
      )}
    </FormDialog>
  );
}

function DisableDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [password, setPassword] = useState('');
  const disable = useMutation({
    mutationFn: () => api.call(route('totp.disable'), { body: { password } }),
    onSuccess: onDone,
  });
  const status = statusOf(disable.error);
  return (
    <ConfirmDialog
      open
      title={t.disableTitle}
      body={t.disableBody}
      confirmLabel={t.disableConfirm}
      pending={disable.isPending}
      canConfirm={password !== ''}
      error={
        !disable.isError
          ? null
          : status === 403
            ? t.wrongPassword
            : status === 429
              ? t.tooMany
              : status === 400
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
    </ConfirmDialog>
  );
}

function RecoveryDialog({ onClose }: { onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const generate = useMutation({
    mutationFn: () => api.call(recoveryCodesRoute, { body: { password } }),
    onSuccess: (data) => setCodes(data.codes),
  });
  if (codes) {
    const text = `${codes.join('\n')}\n`;
    return (
      <InfoDialog title={r.shownTitle} intro={r.shownIntro} doneLabel={r.done} onDone={onClose}>
        <ul aria-label={r.codesLabel} className={s.codes}>
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
        <div className={s.actions}>
          <CopyButton text={codes.join('\n')} label={r.copy} />
          <TextButton onPress={() => download(r.file, text)}>{r.download}</TextButton>
        </div>
      </InfoDialog>
    );
  }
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

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function TotpGroup({ enabled }: { enabled: boolean }) {
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<'setup' | 'disable' | 'recovery' | null>(null);
  const close = () => setDialog(null);
  const done = () => {
    setDialog(null);
    void queryClient.invalidateQueries({ queryKey: ['auth.me'] });
  };
  return (
    <Group title={t.title}>
      <Row label={t.label} info={enabled ? undefined : t.hintOff}>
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
        <Row label={r.label} info={r.hint}>
          <TextButton onPress={() => setDialog('recovery')}>{r.generate}</TextButton>
        </Row>
      )}
      {dialog === 'setup' && <SetupDialog onClose={close} onDone={done} />}
      {dialog === 'disable' && <DisableDialog onClose={close} onDone={done} />}
      {dialog === 'recovery' && <RecoveryDialog onClose={close} />}
    </Group>
  );
}
