// « Claire est en train d’écrire »: the line above the message field, whose place is always there, and the three dots
// next to a name in the left column (specs/api/chat.md#typing).
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { tc } from './strings.ts';
import s from './Typing.module.css';
import { onTypingChange, type Typist, typingIn } from './typists.ts';

/** The same person who stops and starts again is not said again to a screen reader before this. */
const SAY_AGAIN_MS = 60_000;

const useTyping = (conversationId: string, parentId?: string) =>
  useSyncExternalStore(onTypingChange, () => typingIn(conversationId, parentId));

function sentence([one, two, ...others]: readonly Typist[]): string {
  if (!one) return '';
  if (!two) return tc.typing.one(one.name);
  return others.length > 0 ? tc.typing.many : tc.typing.two(one.name, two.name);
}

function Dots() {
  return (
    <span className={s.dots} aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

export function TypingLine(props: { conversationId: string; parentId?: string | undefined }) {
  const typists = useTyping(props.conversationId, props.parentId);
  const text = sentence(typists);
  // What is on screen comes and goes with each pause; what is spoken changes only for someone not just announced.
  const said = useRef(new Map<string, number>());
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    if (typists.length === 0) return setSpoken('');
    const now = Date.now();
    const fresh = typists.some((x) => now - (said.current.get(x.userId) ?? 0) >= SAY_AGAIN_MS);
    if (!fresh) return;
    for (const x of typists) said.current.set(x.userId, now);
    setSpoken(text);
  }, [typists, text]);
  return (
    <>
      <div className={s.line} aria-hidden="true" data-typing={typists.length || undefined}>
        {text && (
          <>
            <Dots />
            <span className={s.text}>{text}</span>
          </>
        )}
      </div>
      <span className={s.spoken} aria-live="polite" data-spoken>
        {spoken}
      </span>
    </>
  );
}

/** A name of the left column, and the dots after it while that person writes in the conversation. */
export function TypingName(props: { conversationId: string; children: ReactNode }) {
  if (useTyping(props.conversationId).length === 0) return props.children;
  return (
    <span className={s.named}>
      <span className={s.name}>{props.children}</span>
      <Dots />
    </span>
  );
}
