import { type RefObject, useLayoutEffect } from 'react';

/**
 * Sizes a textarea to its text, so a message of several lines (or a long one that wraps) shows whole. The CSS
 * `max-height` caps it, then the field scrolls. It is measured again when the value changes and when the field
 * changes width (a window resized, a panel opened), because a narrower field wraps onto more lines.
 */
export function useAutoGrow(field: RefObject<HTMLTextAreaElement | null>, value: string) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures the DOM again whenever the value changes
  useLayoutEffect(() => {
    const el = field.current;
    if (el) fit(el);
  }, [field, value]);

  useLayoutEffect(() => {
    const el = field.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit(el);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [field]);
}

export function fit(el: HTMLTextAreaElement) {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}
