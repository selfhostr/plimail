// Create or edit a label: its name and one of eight colours. Used by the settings page and by the
// « Nouvelle étiquette… » entry of the mail menus, which then puts the new label on the mail.
import { ApiError, route } from '@plimail/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../app/api.ts';
import { LABEL_COLORS, labelsKey, type MailLabel } from '../../screens/mail/labels/labels.ts';
import { lb } from '../../screens/mail/labels/strings.ts';
import { Field, FormDialog } from '../kit/Kit.tsx';
import s from './Labels.module.css';

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return lb.errors.exists;
    if (err.status === 400 && /at most 100/.test(err.message)) return lb.errors.limit;
  }
  return lb.errors.create;
}

export function LabelFormDialog({
  label,
  onClose,
  onSaved,
}: {
  label?: MailLabel;
  onClose: () => void;
  /** After the label is saved: the new or updated label. */
  onSaved?: (label: MailLabel) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(label?.name ?? '');
  const [color, setColor] = useState(label?.color ?? LABEL_COLORS[5]);
  const save = useMutation({
    mutationFn: async (): Promise<MailLabel> => {
      const body = { name: name.trim(), color };
      if (label) return (await api.call(route('labels.update'), { params: { id: label.id }, body })).label;
      return (await api.call(route('labels.create'), { body })).label;
    },
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: labelsKey });
      onSaved?.(saved);
      onClose();
    },
  });
  return (
    <FormDialog
      open
      title={label ? lb.settings.editTitle : lb.settings.createTitle}
      submitLabel={label ? 'Enregistrer' : lb.settings.create}
      pending={save.isPending}
      canSubmit={name.trim() !== ''}
      error={save.isError ? errorText(save.error) : null}
      onSubmit={() => save.mutate()}
      onClose={onClose}
    >
      <Field
        label={lb.settings.name}
        value={name}
        onChange={setName}
        placeholder={lb.settings.namePlaceholder}
        autoFocus
      />
      <fieldset className={s.colors}>
        <legend className={s.legend}>{lb.settings.color}</legend>
        <span className={s.swatches}>
          {LABEL_COLORS.map((hex) => (
            <label key={hex} className={s.swatch} style={{ background: hex }} title={hex}>
              <input
                type="radio"
                name="label-color"
                value={hex}
                checked={color === hex}
                aria-label={lb.settings.colorOption(hex)}
                onChange={() => setColor(hex)}
              />
            </label>
          ))}
        </span>
      </fieldset>
    </FormDialog>
  );
}
