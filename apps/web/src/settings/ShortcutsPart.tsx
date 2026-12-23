import { useState } from 'react';
import { customizable, keyOf, refusal } from '../shortcuts/custom.ts';
import { t } from '../strings.ts';
import { Row } from './Controls.tsx';
import s from './Fields.module.css';
import { Panel, TextButton } from './kit/Kit.tsx';
import { usePatchPreferences, usePreferencesQuery } from './prefs.ts';

const c = t.keyChoice;

/** Général > Raccourcis clavier: « Personnaliser » opens the key of each action of the mail list. */
export function ShortcutsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <TextButton aria-label={`${c.customize} : ${t.general.shortcuts}`} onPress={() => setOpen(true)}>
        {c.customize}
      </TextButton>
      <Panel open={open} title={t.general.shortcuts} onClose={() => setOpen(false)}>
        <Keys />
      </Panel>
    </>
  );
}

function Keys() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  const stored = query.data?.shortcuts ?? {};
  const [capturing, setCapturing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = (next: Record<string, string>) => patch.mutate({ shortcuts: next });
  const choose = (id: string, key: string) => {
    const why = refusal(id, key);
    if (why) return setError(c.refused[why]);
    setError(null);
    setCapturing(null);
    const def = customizable.find((x) => x.id === id)?.key;
    const { [id]: _old, ...rest } = stored;
    save(key === def ? rest : { ...rest, [id]: key });
  };
  const reset = (id: string) => {
    const { [id]: _old, ...rest } = stored;
    save(rest);
  };
  const changed = customizable.filter((x) => x.id in stored);

  return (
    <>
      {customizable.map((x) => {
        const label = c.actions[x.id] ?? x.id;
        const key = keyOf(x.id);
        const custom = key !== x.key;
        return (
          <Row key={x.id} label={label}>
            {() => (
              <div className={s.keyCtl}>
                {custom && (
                  <button
                    type="button"
                    className={s.keyReset}
                    aria-label={c.reset(label)}
                    onClick={() => reset(x.id)}
                  >
                    ↺
                  </button>
                )}
                <button
                  type="button"
                  className={s.keyBtn}
                  data-capturing={capturing === x.id ? '' : undefined}
                  aria-label={c.change(label, key)}
                  onClick={() => {
                    setError(null);
                    setCapturing(x.id);
                  }}
                  onBlur={() => setCapturing((cur) => (cur === x.id ? null : cur))}
                  onKeyDown={(e) => {
                    if (capturing !== x.id) return;
                    if (e.key === 'Tab') return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key === 'Escape') {
                      setCapturing(null);
                      return setError(null);
                    }
                    if (e.ctrlKey || e.metaKey || e.altKey) return;
                    choose(x.id, e.key);
                  }}
                >
                  {capturing === x.id ? c.press : <kbd>{key}</kbd>}
                </button>
              </div>
            )}
          </Row>
        );
      })}
      {error && (
        <p role="alert" className={s.error}>
          {error}
        </p>
      )}
      {changed.length > 0 && (
        <button type="button" className={s.keyResetAll} onClick={() => save({})}>
          {c.resetAll}
        </button>
      )}
    </>
  );
}
