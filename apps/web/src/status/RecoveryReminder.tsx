// A discreet bar, once, for someone with no recovery address: reset links, sign-in codes and security notices
// have nowhere to go. It never blocks anything; « Plus tard » hides it for 30 days on this browser, and it is
// not shown when the server has no system email to send them with, while a link is waiting to be opened or on the security page itself.
import { Button } from '@plimail/ui';
import { Link, useLocation } from '@tanstack/react-router';
import { useState } from 'react';
import { useMe } from '../app/api.ts';
import { useRecoveryEmail } from '../settings/security/recoveryEmail.ts';
import s from './Status.module.css';
import { reminder } from './strings.ts';

const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;
const keyOf = (userId: string) => `plimail.recoveryReminder.${userId}`;

function snoozed(userId: string): boolean {
  try {
    const at = Number(window.localStorage.getItem(keyOf(userId)));
    return Number.isFinite(at) && at > 0 && Date.now() - at < SNOOZE_MS;
  } catch {
    return false;
  }
}

export function RecoveryReminder() {
  const me = useMe().data?.user;
  const onSecurity = useLocation({ select: (l) => l.pathname.startsWith('/settings/security') });
  const recovery = useRecoveryEmail(!!me);
  const [hidden, setHidden] = useState(false);
  if (!me || hidden || onSecurity || !recovery.data) return null;
  if (!recovery.data.canSend) return null;
  if (recovery.data.email !== null || recovery.data.pendingEmail !== null || snoozed(me.id)) return null;
  const t = reminder;
  return (
    <section className={s.issues} aria-label={t.region}>
      <div className={s.reminder}>
        <span className={s.failureText}>
          <span className={s.reminderText}>{t.text}</span>
        </span>
        <div className={s.failureActions}>
          <Link className={s.link} to="/settings/$section" params={{ section: 'security' }}>
            {t.open}
          </Link>
          <Button
            onPress={() => {
              try {
                window.localStorage.setItem(keyOf(me.id), String(Date.now()));
              } catch {
                // Private mode: it comes back next time.
              }
              setHidden(true);
            }}
          >
            {t.later}
          </Button>
        </div>
      </div>
    </section>
  );
}
