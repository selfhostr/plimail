import { useState } from 'react';
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { Select } from '../settings/Controls.tsx';
import fields from '../settings/Fields.module.css';
import { Field, FormDialog, kit, PrimaryButton, Row, TextButton } from '../settings/kit/Kit.tsx';
import s from './Admin.module.css';
import { errorText, useCreateInvite } from './queries.ts';
import { ad } from './strings.ts';

type Expiry = (typeof ad.inviteDialog.expiries)[number]['value'];

/** Copies `text`; false when the browser refuses (no permission, not a secure page). */
export async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The link once the invite exists, and whether the mail went out. A link nobody received is said so. */
function Created({
  result,
  email,
  onClose,
}: {
  result: { inviteUrl: string; emailSent: boolean; emailError: string | null };
  email: string;
  onClose: () => void;
}) {
  const d = ad.inviteDialog;
  const [copied, setCopied] = useState(false);
  return (
    <ModalOverlay className={kit.overlay} isOpen isDismissable onOpenChange={(o) => !o && onClose()}>
      <Modal className={`${kit.modal} ${kit.modalWide}`}>
        <Dialog className={kit.dialog}>
          <Heading slot="title" className={kit.dialogTitle}>
            {d.created}
          </Heading>
          <p
            className={result.emailSent ? kit.dialogText : kit.error}
            role={result.emailSent ? undefined : 'alert'}
          >
            {result.emailSent ? d.sent(email) : d.notSent(result.emailError)}
          </p>
          <div className={s.linkBox}>
            <span className={s.linkLabel}>{d.link}</span>
            <code className={s.link}>{result.inviteUrl}</code>
          </div>
          <p role="status" className={kit.dialogText}>
            {copied ? ad.signup.copied : ''}
          </p>
          <div className={kit.formActions}>
            <TextButton onPress={async () => setCopied(await copy(result.inviteUrl))}>
              {ad.signup.copy}
            </TextButton>
            <PrimaryButton onPress={onClose} autoFocus>
              {d.close}
            </PrimaryButton>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export function InviteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const d = ad.inviteDialog;
  const create = useCreateInvite();
  const [email, setEmail] = useState('');
  const [days, setDays] = useState<Expiry>(7);
  const close = () => {
    setEmail('');
    setDays(7);
    create.reset();
    onClose();
  };
  if (open && create.data) return <Created result={create.data} email={email.trim()} onClose={close} />;
  return (
    <FormDialog
      open={open}
      title={d.title}
      intro={d.intro}
      submitLabel={d.submit}
      pending={create.isPending}
      canSubmit={/^\S+@\S+\.\S+$/.test(email.trim())}
      error={create.error ? errorText(create.error) : null}
      onClose={close}
      onSubmit={() => create.mutate({ email: email.trim(), expiresInDays: days })}
    >
      <Field
        label={d.email}
        type="email"
        value={email}
        onChange={setEmail}
        autoComplete="off"
        autoFocus
        isRequired
      />
      <div className={fields.page}>
        <Row label={d.expiry}>
          <span className={s.pick}>
            <Select aria-label={d.expiry} value={days} options={d.expiries} onChange={setDays} />
          </span>
        </Row>
      </div>
    </FormDialog>
  );
}
