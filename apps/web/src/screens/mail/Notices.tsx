import { IconButton, IconClose } from '@plimail/ui';
import { useState } from 'react';
import { t } from '../../strings.ts';
import s from './MailScreen.module.css';

export type Notice = { id: number; text: string };

let nextId = 1;

/** Errors of the screen's actions. They stay until closed: a failure that fades away unread is a silent one. */
export function useNotices() {
  const [notices, setNotices] = useState<Notice[]>([]);
  return {
    notices,
    notify: (text: string) =>
      setNotices((list) => [...list.filter((n) => n.text !== text), { id: nextId++, text }].slice(-3)),
    dismiss: (id: number) => setNotices((list) => list.filter((n) => n.id !== id)),
  };
}

export function Notices({ notices, dismiss }: { notices: Notice[]; dismiss: (id: number) => void }) {
  return (
    <div className={s.notices}>
      {notices.map((n) => (
        <div key={n.id} role="alert" className={s.notice}>
          <span className={s.noticeText}>{n.text}</span>
          <IconButton
            size="sm"
            aria-label={t.messages.dismiss}
            icon={<IconClose size="sm" />}
            onPress={() => dismiss(n.id)}
          />
        </div>
      ))}
    </div>
  );
}
