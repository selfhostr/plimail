import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { t } from '../../strings.ts';
import s from './ScopeDialog.module.css';

export type Choice = { key: string; label: string; primary?: boolean; danger?: boolean };

/** A question with a few answers, for a recurring event ("this one or all") and for the confirmation of a delete. */
export function ScopeDialog(props: {
  title: string;
  text: string;
  note?: string;
  choices: Choice[];
  busy?: boolean;
  onChoose: (key: string) => void;
  onCancel: () => void;
}) {
  const { title, text, note, choices, busy, onChoose, onCancel } = props;
  return (
    <ModalOverlay
      className={s.overlay}
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
    >
      <Modal className={s.modal}>
        <Dialog role="alertdialog" aria-label={title} className={s.dialog}>
          <Heading slot="title" className={s.title}>
            {title}
          </Heading>
          <p className={s.text}>{text}</p>
          {note && <p className={s.note}>{note}</p>}
          <div className={s.buttons}>
            {choices.map((c) => (
              <AriaButton
                key={c.key}
                className={c.primary ? s.primary : c.danger ? s.danger : s.button}
                isDisabled={busy}
                onPress={() => onChoose(c.key)}
              >
                {c.label}
              </AriaButton>
            ))}
            <AriaButton className={s.button} onPress={onCancel}>
              {t.agenda.scope.cancel}
            </AriaButton>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
