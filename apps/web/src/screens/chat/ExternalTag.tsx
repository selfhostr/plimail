// The mark of an external person (specs/api/chat.md#external-people). The server says it to the members of the
// organisation only, so what a screen of an external person shows holds none.
import { type ChatMember, useChatMe } from './api.ts';
import s from './ExternalTag.module.css';
import { tb } from './moreStrings.ts';

type Marked = { external?: boolean | undefined } | null | undefined;

export function ExternalTag({ of }: { of: Marked }) {
  return of?.external ? <span className={s.tag}>{tb.external}</span> : null;
}

/** A name in a list, with the mark after it. */
export function MarkedName({ name, of }: { name: string; of: Marked }) {
  if (!of?.external) return <span className={s.name}>{name}</span>;
  return (
    <span className={s.named}>
      <span className={s.name}>{name}</span>
      <ExternalTag of={of} />
    </span>
  );
}

/** Whom the user may put in a team or a room: an external person is added by an organisation admin only. */
export function useAddable(members: readonly ChatMember[], inside: readonly string[]): readonly ChatMember[] {
  const admin = useChatMe().data?.role === 'admin';
  return admin ? members : members.filter((m) => !m.external || inside.includes(m.id));
}
