// What would be filed, or was noted by the trial: sender and subject, to read before saying yes.
import s from './Promotions.module.css';
import { pm } from './strings.ts';

export type Preview = { id: string; subject: string; from_name: string; from_email: string };

export function MailList({ messages, label }: { messages: readonly Preview[]; label: string }) {
  return (
    // Scrolls on its own: reachable from the keyboard.
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region takes the focus
    <ul className={s.mails} aria-label={label} tabIndex={0}>
      {messages.map((m) => (
        <li key={m.id} className={s.mail}>
          <span className={s.who}>{m.from_name || m.from_email || pm.noSender}</span>
          <span className={s.line}>{m.subject || pm.noSubject}</span>
        </li>
      ))}
    </ul>
  );
}
