// The theme switch of the profile menus: Système, Sombre, Clair in one row, wired to the preference of
// Réglages > Apparence (settings/prefs.ts, the same strings and the same mutation).
import { MenuItem, MenuSection } from 'react-aria-components';
import { type Theme, useGeneral } from '../settings/prefs.ts';
import { t } from '../strings.ts';
import w from './ThemeSwitch.module.css';

const options = (): readonly { value: Theme; label: string }[] => [
  { value: 'system', label: t.general.themeSystem },
  { value: 'dark', label: t.general.themeDark },
  { value: 'light', label: t.general.themeLight },
];

/** The switch as the last section of a react-aria menu: three radio entries that leave the menu open (`shouldCloseOnSelect`). */
export function ThemeMenuSection() {
  const { general, setTheme } = useGeneral();
  return (
    <MenuSection
      aria-label={t.general.theme}
      className={w.group}
      selectionMode="single"
      disallowEmptySelection
      shouldCloseOnSelect={false}
      selectedKeys={[general.theme]}
      onSelectionChange={(keys) => {
        const next = [...keys][0];
        if (next === 'system' || next === 'dark' || next === 'light') setTheme(next);
      }}
    >
      {options().map((o) => (
        <MenuItem key={o.value} id={o.value} className={w.option}>
          {o.label}
        </MenuItem>
      ))}
    </MenuSection>
  );
}

/** The same switch under the hand-made menu of the chat: radio buttons with `data-nav`, which its arrow keys walk through. */
export function ThemeSwitch() {
  const { general, setTheme } = useGeneral();
  return (
    // biome-ignore lint/a11y/useSemanticElements: a segmented control, not a fieldset
    <div role="radiogroup" aria-label={t.general.theme} className={w.group}>
      {options().map((o) => (
        // biome-ignore lint/a11y/useSemanticElements: a segmented control, not an input
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={general.theme === o.value}
          className={w.option}
          data-nav=""
          data-selected={general.theme === o.value ? '' : undefined}
          onClick={() => setTheme(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
