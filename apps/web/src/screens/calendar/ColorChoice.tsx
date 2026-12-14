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
