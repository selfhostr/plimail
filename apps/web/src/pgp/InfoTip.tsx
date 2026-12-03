import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button, Popover } from 'react-aria-components';
import s from './Pgp.module.css';
import { pgp } from './strings.ts';

/**
 * A small (i) next to a label, instead of a line of help under it: the text shows on hover and on keyboard focus,
 * and stays open once pressed (click, Enter or Space) until Escape or a click elsewhere.
 */
export function InfoTip({ children }: { children: ReactNode }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [escaped, setEscaped] = useState(false);
  const open = (hover || focus || pinned) && !escaped;

  useEffect(() => {
    if (!pinned) return;
    const away = (e: PointerEvent) => {
      const target = e.target as Node;
      if (trigger.current?.contains(target) || document.getElementById(id)?.contains(target)) return;
      setPinned(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [pinned, id]);

  return (
    <>
      <Button
        ref={trigger}
        className={s.info}
        aria-label={pgp.info}
        aria-describedby={open ? id : undefined}
        aria-expanded={pinned}
        onHoverChange={(h) => {
          setHover(h);
          if (!h) setEscaped(false);
        }}
        onFocusChange={(f) => {
          setFocus(f);
          if (!f) setEscaped(false);
        }}
        onPress={() => {
          setEscaped(false);
          setPinned((p) => !p);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setPinned(false);
            setEscaped(true);
          }
        }}
      >
        <svg
          viewBox="0 0 24 24"
          width={15}
          height={15}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          focusable="false"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5M12 8h.01" />
        </svg>
      </Button>
      <Popover
        triggerRef={trigger}
        isOpen={open}
        isNonModal
        placement="bottom start"
        offset={6}
        className={s.tip}
      >
        <div id={id} role="tooltip">
          {children}
        </div>
      </Popover>
    </>
  );
}
