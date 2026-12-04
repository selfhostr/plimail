// A message that asks for a read receipt (`Disposition-Notification-To`): the answer is the reader's, and
// is never sent without it unless the setting says `always`. The server decides what may be offered
// (`mailSend.getReadReceipt`), this only shows it.
import { route } from '@plimail/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { notify } from './Notices.tsx';
import s from './ReadingPane.module.css';

const key = (id: string) => ['mailSend.getReadReceipt', id] as const;

export function ReadReceipt({ messageId }: { messageId: string }) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: key(messageId),
    queryFn: ({ signal }) =>
      api.call(route('mailSend.getReadReceipt'), { params: { id: messageId } }, { signal }),
    staleTime: 60_000,
    retry: false,
  });
  const answer = async (action: 'send' | 'ignore', confirm?: boolean) => {
    try {
      await api.call(route('mailSend.answerReadReceipt'), {
        params: { id: messageId },
        body: { action, ...(confirm ? { confirm } : {}) },
      });
      if (action === 'send') notify(t.receipt.sent, 'info');
    } catch {
      notify(t.receipt.error);
    }
    void qc.invalidateQueries({ queryKey: key(messageId) });
  };
  // `always`: the reader asked for these to go out by themselves, once, when they are not doubtful.
  const auto = useRef('');
  const mustAuto = data?.status === 'ok' && data.mode === 'always';
  // biome-ignore lint/correctness/useExhaustiveDependencies: one send per message
  useEffect(() => {
    if (!mustAuto || auto.current === messageId) return;
    auto.current = messageId;
    void answer('send');
  }, [mustAuto, messageId]);

  if (!data || (data.status !== 'ok' && data.status !== 'confirm') || mustAuto) return null;
  const doubtful = data.status === 'confirm';
  return (
    <section className={s.images} aria-label={t.receipt.asked}>
      <span className={s.imagesText}>{t.receipt.text(data.address ?? '', doubtful)}</span>
      <span className={s.imagesActions}>
        <button type="button" className={s.imagesAction} onClick={() => void answer('send', doubtful)}>
          {t.receipt.send}
        </button>
        <button type="button" className={s.imagesAction} onClick={() => void answer('ignore')}>
          {t.receipt.ignore}
        </button>
      </span>
    </section>
  );
}
