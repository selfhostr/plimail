import { useState } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import s from './IcsAttachment.module.css';
import { ImportDialog } from './ImportDialog.tsx';
import { useMessageInvitation } from './invitationQueries.ts';
import { ti } from './moreStrings.ts';

/**
 * "Ajouter à l'agenda" beside a .ics attachment. When the mail is an invitation, its card above the body already
 * answers and adds it, so the button is not offered twice.
 */
export function IcsAttachmentButton({
  messageId,
  filename,
  href,
}: {
  messageId: string;
  filename: string;
  href: string;
}) {
  const invitation = useMessageInvitation(messageId);
  const [open, setOpen] = useState(false);
  // Until the mail's invitation is known, nothing is offered: a card may be about to appear.
  if (!invitation.isFetched || invitation.data?.invitation) return null;
  return (
    <>
      <AriaButton className={s.add} aria-label={ti.addAttachment(filename)} onPress={() => setOpen(true)}>
        {ti.addToCalendar}
      </AriaButton>
      {open && (
        <ImportDialog source={{ kind: 'attachment', url: href, filename }} close={() => setOpen(false)} />
      )}
    </>
  );
}
