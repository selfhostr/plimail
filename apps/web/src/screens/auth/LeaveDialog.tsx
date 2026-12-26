// Asked by a sign-out that would lose a text (`app/leave.ts`), over the app and over the lock screen alike.
import { p } from '../../pages/strings.ts';
import { ConfirmDialog } from '../../settings/kit/Kit.tsx';

export function LeaveDialog({ onAnswer }: { onAnswer: (go: boolean) => void }) {
  return (
    <ConfirmDialog
      open
      title={p.signOut.lost.title}
      body={p.signOut.lost.body}
      confirmLabel={p.signOut.lost.go}
      onConfirm={() => onAnswer(true)}
      onCancel={() => onAnswer(false)}
    >
      {/* The one window drawn while the session is locked (app/Gate.module.css): it shows nothing of the mail. */}
      <span hidden data-over-lock="" />
    </ConfirmDialog>
  );
}
