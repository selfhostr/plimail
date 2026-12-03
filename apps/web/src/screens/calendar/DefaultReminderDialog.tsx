import { useState } from 'react';
import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import type { Calendar } from '../../app/api.ts';
import d from './CalendarManage.module.css';
import { writeError } from './errors.ts';
import { tr } from './moreStrings.ts';
import { ReminderEditor } from './ReminderEditor.tsx';
import { useReminderDefaults, useSetReminderDefaults } from './reminderQueries.ts';
import { type Reminder, sameReminders } from './reminders.ts';
import { browserZone } from './zone.ts';

/** The reminders a new event of this calendar starts with. */
export function DefaultReminderDialog({ calendar, close }: { calendar: Calendar; close: () => void }) {
  const name = calendar.displayName ?? calendar.name;
  const current = useReminderDefaults().data?.get(calendar.id) ?? [];
  const save = useSetReminderDefaults();
  const [edited, setEdited] = useState<Reminder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const value = edited ?? current;
  // Defaults are relative: an absolute date would be the same for every event.
  const relativeOnly = value.every((r) => r.kind === 'relative');

  return (
    <ModalOverlay
      className={d.overlay}
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) close();
      }}
      UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
    >
      <Modal className={d.modal}>
        <Dialog aria-label={tr.defaultTitle(name)} className={d.dialog}>
          <form
            className={d.form}
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              save.mutate(
                { calendarId: calendar.id, reminders: value },
                { onSuccess: close, onError: (err) => setError(writeError(err) || tr.saveFailed) },
              );
            }}
          >
            <Heading slot="title" className={d.title}>
              {tr.defaultTitle(name)}
            </Heading>
            <p className={d.hint}>{tr.defaultText}</p>
            <ReminderEditor value={value} onChange={setEdited} zone={browserZone()} />
            {error && (
              <p role="alert" className={d.error}>
                {error}
              </p>
            )}
            <div className={d.buttons}>
              <AriaButton
                type="submit"
                className={d.primary}
                isDisabled={save.isPending || !relativeOnly || sameReminders(value, current)}
              >
                {tr.save}
              </AriaButton>
              <AriaButton className={d.button} onPress={close}>
                {tr.cancel}
              </AriaButton>
            </div>
          </form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
