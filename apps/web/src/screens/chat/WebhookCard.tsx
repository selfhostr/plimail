// The card a webhook sends with its text: a status dot and word, a title and the fields in two columns, no frame.

import type { ChatCard } from '@plimail/contract';
import { cx } from '@plimail/ui';
import s from './Chat.module.css';
import { tc } from './strings.ts';

type Card = ChatCard;

export const statusClass = { ok: s.dotOk, warn: s.dotWarn, bad: s.dotBad } as const;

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
  return (
    <div className={s.card} data-status={card.status ?? undefined}>
      {!hideHead && ((card.title && !hideTitle) || card.status) && (
        <div className={s.cardHead}>
          {card.status && (
            <span
              className={cx(s.dot, statusClass[card.status])}
              aria-hidden="true"
            />
          )}
          {card.status && <span className={s.cardStatus}>{tc.status[card.status]}</span>}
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
