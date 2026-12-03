import { Radio, RadioGroup } from 'react-aria-components';
import s from './Accounts.module.css';
import { ACCOUNT_COLORS, safeColor } from './palette.ts';
import { m } from './strings.ts';

/** The choice of an account's colour: the palette, one at a time. A colour from elsewhere stays selectable. */
export function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  const current = safeColor(value).toLowerCase();
  const options: string[] = (ACCOUNT_COLORS as readonly string[]).includes(current)
    ? [...ACCOUNT_COLORS]
    : [current, ...ACCOUNT_COLORS];
  return (
    <RadioGroup
      aria-label={m.color.label}
      orientation="horizontal"
      value={current}
      onChange={onChange}
      className={s.swatches}
    >
      {options.map((c) => (
        <Radio
          key={c}
          value={c}
          aria-label={m.color.option(m.color.names[c] ?? c)}
          className={s.swatch}
          style={{ background: c }}
        />
      ))}
    </RadioGroup>
  );
}
