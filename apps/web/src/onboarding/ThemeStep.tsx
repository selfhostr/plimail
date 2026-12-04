import { Button } from '@plimail/ui';
import { useId } from 'react';
import { useGeneral } from '../settings/prefs.ts';
import { t } from '../strings.ts';
import { applyTheme, type Theme } from '../theme.ts';
import s from './Onboarding.module.css';

const themes: readonly Theme[] = ['light', 'dark', 'system'];

/** The look of the app, applied as soon as it is chosen; the last step before the mailbox. */
export function ThemeStep({ onDone }: { onDone: () => void }) {
  const { general, setTheme } = useGeneral();
  const name = useId();
  const w = t.onboarding.theme;
  const choose = (theme: Theme) => {
    applyTheme(theme);
    setTheme(theme);
  };
  return (
    <section aria-labelledby="theme-title">
      <h1 id="theme-title" className={s.title}>
        {w.title}
      </h1>
      <p className={s.sub}>{w.sub}</p>
      <fieldset className={s.themes}>
        <legend className={s.srOnly}>{w.title}</legend>
        {themes.map((theme) => (
          <label key={theme} className={s.themeCard} data-theme-preview={theme}>
            <input
              type="radio"
              name={name}
              checked={general.theme === theme}
              onChange={() => choose(theme)}
            />
            <span className={s.preview} aria-hidden="true">
              <span className={s.previewBar} />
              <span className={s.previewList}>
                <span />
                <span />
                <span />
              </span>
            </span>
            <span className={s.themeName}>{w.names[theme]}</span>
          </label>
        ))}
      </fieldset>
      <div className={s.actions}>
        <Button variant="primary" onPress={onDone}>
          {w.finish}
        </Button>
        <Button onPress={onDone}>{t.onboarding.skip}</Button>
      </div>
    </section>
  );
}
