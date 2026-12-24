// A step of adding an account that is one sentence or a short form, and the button that goes on: the first-run page and
// the dialog of Réglages place the same `StepView`, each in its own frame.
import type { ReactNode } from 'react';
import { FormDialog, TextButton } from '../kit/Kit.tsx';
import { a } from './strings.ts';

export type StepView = {
  body: ReactNode;
  /** What goes on; null while there is nothing to press. */
  action: { label: string; run: () => void; disabled?: boolean } | null;
  extra?: ReactNode;
  pending?: boolean;
};

/** « Retour », on the left of the buttons. */
export const BackButton = ({ onPress, isDisabled }: { onPress: () => void; isDisabled?: boolean }) => (
  <TextButton onPress={onPress} isDisabled={isDisabled ?? false}>
    {a.form.back}
  </TextButton>
);

export function StepDialog({
  title,
  view,
  onBack,
  onClose,
}: {
  title: string;
  view: StepView;
  onBack?: (() => void) | undefined;
  onClose: () => void;
}) {
  return (
    <FormDialog
      open
      title={title}
      submitLabel={view.action?.label ?? a.form.next}
      pending={view.pending ?? false}
      canSubmit={view.action !== null && !view.action.disabled}
      onSubmit={() => view.action?.run()}
      onClose={onClose}
      extraAction={
        <>
          {onBack && <BackButton onPress={onBack} isDisabled={view.pending ?? false} />}
          {view.extra}
        </>
      }
    >
      {view.body}
    </FormDialog>
  );
}
