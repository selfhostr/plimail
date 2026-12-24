// The card a webhook sends with its text: a status dot and word, a title and the fields in two columns, no frame.

import type { ChatCard, ChatCardStatus } from '@plimail/contract';
import { cx } from '@plimail/ui';
import s from './Chat.module.css';
import { tc } from './strings.ts';

type Card = ChatCard;

export const statusClass = { ok: s.dotOk, warn: s.dotWarn, bad: s.dotBad } as const;

/** The status of a card; null for none and for one a later server added, which has neither a colour nor a word here. */
export const knownStatus = (status: ChatCardStatus | null | undefined): ChatCardStatus | null =>
  status && status in statusClass ? status : null;

export function WebhookCard({
  card,
  children,
  hideTitle = false,
  hideHead = false,
}: {
  card: Card;
  children: React.ReactNode;
  /** The title is already shown above (a post's heading). */
  hideTitle?: boolean;
  /** The status is shown elsewhere too (next to a post's heading): no head line at all. */
  hideHead?: boolean;
}) {
  const status = knownStatus(card.status);
  return (
    <div className={s.card} data-status={status ?? undefined}>
      {!hideHead && ((card.title && !hideTitle) || status) && (
        <div className={s.cardHead}>
          {status && <span className={cx(s.dot, statusClass[status])} aria-hidden="true" />}
          {status && <span className={s.cardStatus}>{tc.status[status]}</span>}
          {card.title && !hideTitle && <span className={s.cardTitle}>{card.title}</span>}
        </div>
      )}
      {children}
      {card.fields.length > 0 && (
        <dl className={s.fields}>
          {card.fields.map((f, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one card never move
            <div key={i} className={s.fieldRow}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
