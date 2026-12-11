// "Plus tard": set a message aside until a chosen time (`mail.snooze`); the server brings it back then.
import type { RefObject } from 'react';
import { Menu, MenuItem, Popover } from 'react-aria-components';
import { timeOptions } from '../../i18n/core.ts';
import { swissLocale } from '../../shell/swissLocale.ts';
import { t } from '../../strings.ts';
import p from './Popover.module.css';

export type Preset = { id: string; label: string; until: Date };

function at(day: Date, hours: number): Date {
  const d = new Date(day);
  d.setHours(hours, 0, 0, 0);
  return d;
}

function addDays(day: Date, n: number): Date {
  const d = new Date(day);
  d.setDate(d.getDate() + n);
  return d;
}

/**
 * The usual choices from `now`: this evening (before 17:00), tomorrow morning, Saturday morning (Monday to
 * Thursday), next Monday morning. All within the server's 30 days.
 */
export function snoozePresets(now: Date): Preset[] {
  const s = t.snooze;
  const out: Preset[] = [];
  if (now.getHours() < 17) out.push({ id: 'evening', label: s.evening, until: at(now, 18) });
  out.push({ id: 'tomorrow', label: s.tomorrow, until: at(addDays(now, 1), 8) });
  const day = now.getDay(); // 0 Sunday … 6 Saturday
  if (day >= 1 && day <= 4)
    out.push({ id: 'weekend', label: s.weekend, until: at(addDays(now, 6 - day), 8) });
  const toMonday = day === 0 ? 1 : 8 - day;
  out.push({ id: 'nextWeek', label: s.nextWeek, until: at(addDays(now, toMonday), 8) });
  return out;
}

export function snoozeWhen(d: Date): string {
  return new Intl.DateTimeFormat(swissLocale(), {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    ...timeOptions(),
  }).format(d);
}

export function SnoozePopover({
  now,
  triggerRef,
  isOpen,
  onOpenChange,
  onSnooze,
}: {
  now: Date;
  triggerRef: RefObject<Element | null>;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onSnooze: (until: Date, label: string) => void;
}) {
  const presets = snoozePresets(now);
  return (
    <Popover
      triggerRef={triggerRef}
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      placement="bottom end"
      className={p.popover}
      aria-label={t.snooze.menu}
    >
      <Menu
        aria-label={t.snooze.menu}
        className={p.menu}
        autoFocus="first"
        onAction={(key) => {
          const preset = presets.find((x) => x.id === key);
          if (!preset) return;
          onOpenChange(false);
          onSnooze(preset.until, snoozeWhen(preset.until));
        }}
      >
        {presets.map((x) => (
          <MenuItem key={x.id} id={x.id} textValue={x.label} className={p.item}>
            <span className={p.itemText}>
              <span>{x.label}</span>
              <span className={p.hint}>{snoozeWhen(x.until)}</span>
            </span>
          </MenuItem>
        ))}
      </Menu>
    </Popover>
  );
}
