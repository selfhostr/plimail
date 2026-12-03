import { Button } from '@plimail/ui';
import { useQueries } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { t } from '../../strings.ts';
import s from './Dialogs.module.css';
import { Sheet } from './Dialogs.tsx';
import { type DuplicateSet, mergePlan } from './merge.ts';
import { displayName } from './model.ts';
import { bookRoutes, type ContactDetail } from './routes.ts';

const c = t.contactsPage;

function Summary({ card, tag }: { card: ContactDetail; tag?: string }) {
  return (
    <div className={s.card}>
      {tag && <span className={s.tag}>{tag}</span>}
      <strong>{displayName(card) || c.unnamed}</strong>
      {card.organization && <span>{card.organization}</span>}
      {card.emails.map((e) => (
        <span key={e.value}>{e.value}</span>
      ))}
      {card.phones.map((p) => (
        <span key={p.value}>{p.value}</span>
      ))}
      {card.categories.length > 0 && <span>{card.categories.join(', ')}</span>}
    </div>
  );
}

function MergeSet({
  set,
  busy,
  readOnly,
  onMerge,
}: {
  set: DuplicateSet;
  busy: boolean;
  readOnly: boolean;
  onMerge: (plan: ReturnType<typeof mergePlan>) => void;
}) {
  const results = useQueries({
    queries: set.contacts.map((x) => ({
      queryKey: ['addressBooks.getContact', { id: x.id }],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api.call(bookRoutes.getContact, { params: { id: x.id } }, { signal }),
    })),
  });
  const cards = results.flatMap((r) => (r.data ? [r.data] : []));
  const ready = cards.length === set.contacts.length;
  const plan = ready ? mergePlan(cards) : null;
  return (
    <section className={s.set} aria-label={c.mergeSharing(set.email)}>
      <div className={s.setHead}>
        <span>{c.mergeSharing(set.email)}</span>
        <Button
          variant="primary"
          isDisabled={!plan || busy || readOnly}
          onPress={() => plan && onMerge(plan)}
          aria-label={`${c.mergeGo} (${set.email})`}
        >
          {c.mergeGo}
        </Button>
      </div>
      {plan && (
        <>
          <div className={s.cards}>
            <Summary card={plan.keep} tag={c.mergeKeep} />
            {plan.remove.map((r) => (
              <Summary key={r.id} card={r} tag={c.mergeRemove} />
            ))}
          </div>
          <div className={s.card}>
            <span className={s.tag}>{c.mergeResult}</span>
            <strong>{plan.write.formattedName || c.unnamed}</strong>
            {plan.write.organization && <span>{plan.write.organization}</span>}
            {plan.write.emails?.map((e) => (
              <span key={e.value}>{e.value}</span>
            ))}
            {plan.write.phones?.map((p) => (
              <span key={p.value}>{p.value}</span>
            ))}
            {(plan.write.categories?.length ?? 0) > 0 && <span>{plan.write.categories?.join(', ')}</span>}
          </div>
        </>
      )}
    </section>
  );
}

/** Shows what each set of duplicates becomes before anything is written. */
export function MergeDialog({
  sets,
  busy,
  readOnly,
  error,
  onMerge,
  onClose,
}: {
  sets: DuplicateSet[];
  busy: boolean;
  readOnly: (set: DuplicateSet) => boolean;
  error: boolean;
  onMerge: (plan: ReturnType<typeof mergePlan>) => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={c.mergeTitle} onClose={onClose} wide>
      <p className={s.text}>{sets.length ? c.mergeBody : c.mergeNone}</p>
      {sets.map((set) => (
        <MergeSet
          key={set.contacts.map((x) => x.id).join()}
          set={set}
          busy={busy}
          readOnly={readOnly(set)}
          onMerge={onMerge}
        />
      ))}
      {error && (
        <p role="alert" className={s.error}>
          {c.mergeFailed}
        </p>
      )}
      <div className={s.actions}>
        <Button onPress={onClose}>{c.close}</Button>
      </div>
    </Sheet>
  );
}
