import { IconClose } from '@plimail/ui';
import { useEffect, useRef } from 'react';
import { Button, Tooltip, TooltipTrigger } from 'react-aria-components';
import { closeToast, holdToast, releaseToast, type ToastItem, useToastItems } from './store.ts';
import s from './Toast.module.css';

function ToastView({ item, host }: { item: ToastItem; host: () => HTMLElement | null }) {
  const { id } = item;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the pointer and the focus only pause the clock
    <div
      className={s.toast}
      data-toast
      data-tone={item.tone ?? 'info'}
      data-undo-notice={item.progress ? '' : undefined}
      role={item.tone === 'error' ? 'alert' : undefined}
      onMouseEnter={() => holdToast(id)}
      onMouseLeave={() => releaseToast(id)}
      onFocus={() => holdToast(id)}
      onBlur={() => releaseToast(id)}
    >
      <span className={s.text}>{item.text}</span>
      {item.actions?.map((a) => (
        <Button
          key={a.label}
          className={s.action}
          onPress={() => {
            a.run();
            closeToast(id, 'acted');
          }}
        >
          {a.label}
        </Button>
      ))}
      <TooltipTrigger delay={400} closeDelay={0}>
        <Button
          className={s.close}
          aria-label={item.close.label}
          onPress={() => {
            item.close.run?.();
            closeToast(id, 'closed');
          }}
        >
          <IconClose size="sm" />
        </Button>
        <Tooltip placement="top" offset={6} className={s.tip} UNSTABLE_portalContainer={host() ?? undefined}>
          {item.close.label}
        </Tooltip>
      </TooltipTrigger>
      {item.progress && item.ms !== null ? (
        <span
          aria-hidden="true"
          className={s.progress}
          data-toast-progress
          style={{ animationDuration: `${item.ms}ms` }}
        />
      ) : null}
    </div>
  );
}

/** Bottom right, as every notice: this is how far up the compose window (or its folded bar) pushes them. */
export const GAP = 8;

/** The space the compose window takes at the bottom right, so the notices stack just above it. */
export function liftFor(region: DOMRect, win: DOMRect | undefined, viewportH: number): number {
  if (!win || win.width === 0) return 0;
  const overlapsX = win.right > region.left && win.left < region.right;
  const overlapsY = win.bottom > region.top - GAP;
  return overlapsX && overlapsY ? Math.max(0, viewportH - win.top) : 0;
}

/**
 * Every notice of the app, one line each, at the bottom right of the window. The compose window sits there
 * too: when it is in the way (open, folded to its bar, or dragged over), the notices stack above it.
 */
export function ToastRegion() {
  const items = useToastItems();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || items.length === 0) return;
    let frame = 0;
    const place = () => {
      // Measured without the lift it already has: the region's own rest position.
      el.style.setProperty('--toast-lift', '0px');
      const region = el.getBoundingClientRect();
      // Several windows may be open: the stack clears the highest one that is in the way.
      const lift = Math.max(
        0,
        ...[...document.querySelectorAll('[data-compose-window]')].map((w) =>
          liftFor(region, w.getBoundingClientRect(), window.innerHeight),
        ),
      );
      el.style.setProperty('--toast-lift', `${lift}px`);
      frame = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(frame);
  }, [items.length]);
  return (
    <div ref={ref} className={s.region} data-toast-region aria-live="polite" aria-relevant="additions text">
      {items.map((item) => (
        <ToastView key={item.id} item={item} host={() => ref.current} />
      ))}
    </div>
  );
}
