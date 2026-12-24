// Général > Aperçu: a few lines of a mail list, beside the choices that change it. They are drawn with the app's own
// colours, sizes and spacing, so they follow the choice as the rest of the app does.
import { formatDate } from '../i18n/core.ts';
import { t } from '../strings.ts';
import { Group, kit } from './kit/Kit.tsx';
import s from './Preview.module.css';
import { useGeneral } from './prefs.ts';

const time = (hour: number, minute: number) =>
  formatDate(new Date(2026, 0, 5, hour, minute), { hour: '2-digit', minute: '2-digit' });

export function Preview() {
  // Read so that the hours change with their format.
  useGeneral();
  const p = t.sampleMails;
  const mails = [
    { from: 'Claire Martin', subject: p.subjects[0], at: time(9, 52) },
    { from: 'Théo Rossier', subject: p.subjects[1], at: time(9, 14) },
    { from: p.club, subject: p.subjects[2], at: p.yesterday },
  ];
  return (
    <Group title={p.title} sample>
      <div className={`${kit.flush} ${s.list}`} aria-hidden="true" data-preview="">
        {mails.map((m) => (
          <div key={m.from} className={s.mail}>
            <span className={s.avatar}>{m.from.charAt(0)}</span>
            <span className={s.text}>
              <span className={s.head}>
                <strong>{m.from}</strong>
                <span className={s.soft}>{m.at}</span>
              </span>
              <span className={s.soft}>{m.subject}</span>
            </span>
          </div>
        ))}
      </div>
    </Group>
  );
}
