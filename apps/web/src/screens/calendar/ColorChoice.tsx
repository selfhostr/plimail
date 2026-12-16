// The colour of a calendar: the presets, then any colour from the native picker. The chosen one wears a check
// in dark or light ink, whichever reads better on it (color.ts).
import { useId } from 'react';
import { IconCheck } from '../mail/icons.tsx';
import c from './ColorChoice.module.css';
import { inkOn, SWATCHES } from './color.ts';
import { tc } from './moreStrings.ts';

const HEX = /^#[0-9a-f]{6}$/i;

/** A ring of the presets' hues: the picker's face until a colour of its own is chosen. */
const RING = `conic-gradient(${[...SWATCHES, SWATCHES[0]].join(', ')})`;

/** `#RRGGBB` for the native input, which accepts nothing else. */
function inputValue(color: string): string {
  return HEX.test(color) ? color.toLowerCase() : '#4b6bff';
}

export function ColorChoice({
  legend,
  value,
  onChange,
}: {
  legend: string;
  value: string;
  onChange: (color: string) => void;
}) {
  const name = useId();
  const current = value.trim().toLowerCase();
  const custom = !SWATCHES.includes(current);
  return (
    <fieldset className={c.swatches}>
      <legend className="sr-only">{legend}</legend>
      {SWATCHES.map((color) => (
        <label
          key={color}
          className={c.swatch}
          style={{ background: color }}
          data-on={current === color || undefined}
        >
          <input
            type="radio"
            name={name}
            className="sr-only"
            value={color}
            aria-label={color}
            checked={current === color}
            onChange={() => onChange(color)}
          />
          {current === color ? (
            <span aria-hidden="true" className={c.check} style={{ color: inkOn(color) }}>
              <IconCheck size="sm" />
            </span>
          ) : null}
        </label>
      ))}
      <label
        className={c.swatch}
        style={{ background: custom ? inputValue(current) : RING }}
        data-on={custom || undefined}
        data-custom=""
      >
        <input
          type="color"
          className={c.native}
          aria-label={tc.manage.customColor}
          value={inputValue(current)}
          onChange={(e) => onChange(e.currentTarget.value.toLowerCase())}
        />
        {custom ? (
          <span aria-hidden="true" className={c.check} style={{ color: inkOn(inputValue(current)) }}>
            <IconCheck size="sm" />
          </span>
        ) : null}
      </label>
    </fieldset>
  );
}

/**
 * The colour of one event: its calendar's (the first swatch, `null`), or one of `colors`, the palette less the
 * colours of the user's other calendars (`Calendar.eventColors`). A colour that is not offered is not drawn.
 */
export function EventColorChoice({
  legend,
  calendarLabel,
  calendarColor,
  colors,
  value,
  onChange,
}: {
  legend: string;
  calendarLabel: string;
  calendarColor: string | undefined;
  colors: readonly string[];
  value: string | null;
  onChange: (color: string | null) => void;
}) {
  const name = useId();
  const current = value?.trim().toLowerCase() ?? null;
  const own = calendarColor ?? '#8a919c';
  const options: { color: string | null; label: string; fill: string }[] = [
    { color: null, label: calendarLabel, fill: own },
    ...colors
      .filter((color) => color.toLowerCase() !== own.toLowerCase())
      .map((color) => ({ color, label: color, fill: color })),
  ];
  return (
    <fieldset className={c.swatches}>
      <legend className="sr-only">{legend}</legend>
      {options.map((o) => {
        const on = current === o.color || (o.color === null && current?.toLowerCase() === own.toLowerCase());
        return (
          <label
            key={o.color ?? 'calendar'}
            className={c.swatch}
            style={{ background: o.fill }}
            data-on={on || undefined}
            data-calendar={o.color === null ? '' : undefined}
            title={o.color === null ? calendarLabel : undefined}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              value={o.color ?? ''}
              aria-label={o.label}
              checked={on}
              onChange={() => onChange(o.color)}
            />
            {on ? (
              <span aria-hidden="true" className={c.check} style={{ color: inkOn(o.fill) }}>
                <IconCheck size="sm" />
              </span>
            ) : null}
          </label>
        );
      })}
    </fieldset>
  );
}
