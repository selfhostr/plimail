// The filters under the search field. They are a view of the query text (see query.ts): changing one rewrites
// the text, and typing in the field moves them. Account is the one exception, it is a parameter of the
// request, not an operator.
import { useQueries } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useAccounts } from '../app/api.ts';
import { foldersQuery } from '../screens/mail/queries.ts';
import { folderLabel, sidebarFolders } from '../shell/folders.ts';
import { t } from '../strings.ts';
import { type Filters, type Period, periodOf, withPeriod } from './query.ts';
import s from './Search.module.css';
import { useSavedSearchActions } from './store.ts';

type Props = {
  filters: Filters;
  /** `now` is the clock the period presets count from. */
  now: Date;
  account: string;
  /** `commit` is false while typing (the search follows after a pause) and true for a click. */
  onChange: (next: Filters, commit: boolean) => void;
  onAccount: (id: string) => void;
  onReset: () => void;
  /** The text to save as a smart folder. */
  query: string;
};

export function FilterPanel({ filters: f, now, account, onChange, onAccount, onReset, query }: Props) {
  const f_ = t.search.filters;
  const accounts = useAccounts();
  const list = (accounts.data ?? []).filter((a) => !account || a.id === account);
  const folderResults = useQueries({ queries: list.map((a) => foldersQuery(a.id)) });
  const paths = new Map<string, string>();
  for (const r of folderResults) {
    for (const folder of sidebarFolders(r.data ?? [])) {
      if (!paths.has(folder.path)) paths.set(folder.path, folderLabel(folder));
    }
  }
  if (f.folder && !paths.has(f.folder)) paths.set(f.folder, f.folder);
  // A preset that lands on the same dates as "custom" is read back as the preset: remember the choice.
  const [custom, setCustom] = useState(false);
  const period = custom ? 'custom' : periodOf(f, now);
  const set = (patch: Partial<Filters>, commit = true) => onChange({ ...f, ...patch }, commit);

  return (
    <section className={s.panel} aria-label={f_.panel}>
      <div className={s.grid}>
        <TextField label={f_.from} value={f.from} onChange={(from) => set({ from }, false)} />
        <TextField label={f_.to} value={f.to} onChange={(to) => set({ to }, false)} />
        <TextField label={f_.subject} value={f.subject} onChange={(subject) => set({ subject }, false)} />
        <TextField label={f_.text} value={f.text} onChange={(text) => set({ text }, false)} />
        <Select label={f_.account} value={account} onChange={onAccount}>
          <option value="">{f_.allAccounts}</option>
          {(accounts.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </Select>
        <Select label={f_.folder} value={f.folder} onChange={(folder) => set({ folder })}>
          <option value="">{f_.allFolders}</option>
          {[...paths].map(([path, label]) => (
            <option key={path} value={path}>
              {label}
            </option>
          ))}
        </Select>
        <Select
          label={f_.period}
          value={period}
          onChange={(p) => {
            setCustom(p === 'custom');
            onChange(withPeriod(f, p as Period, now), true);
          }}
        >
          {(['any', 'today', '7d', '30d', 'custom'] as const).map((p) => (
            <option key={p} value={p}>
              {f_.periods[p]}
            </option>
          ))}
        </Select>
        {period === 'custom' ? (
          <div className={s.dates}>
            <DateField label={f_.after} value={f.after} onChange={(after) => set({ after })} />
            <DateField label={f_.before} value={f.before} onChange={(before) => set({ before })} />
          </div>
        ) : (
          <SizeField />
        )}
      </div>
      <div className={s.checks}>
        <Check label={f_.attachment} checked={f.attachment} onChange={(attachment) => set({ attachment })} />
        <Check
          label={f_.unread}
          checked={f.read === 'unread'}
          onChange={(on) => set({ read: on ? 'unread' : null })}
        />
        <Check label={f_.starred} checked={f.starred} onChange={(starred) => set({ starred })} />
        {period === 'custom' && <SizeField />}
      </div>
      <div className={s.foot}>
        <Save query={query} />
        <button type="button" className={s.link} onClick={onReset}>
          {f_.reset}
        </button>
      </div>
    </section>
  );
}

function Save({ query }: { query: string }) {
  const [name, setName] = useState('');
  const [done, setDone] = useState(false);
  const actions = useSavedSearchActions();
  const f = t.search.filters;
  const disabled = !query.trim();
  return (
    <form
      className={s.save}
      onSubmit={(e) => {
        e.preventDefault();
        if (disabled || !name.trim()) return;
        if (!actions.save(name, query)) return;
        setName('');
        setDone(true);
      }}
    >
      <input
        className={s.input}
        aria-label={f.saveName}
        placeholder={f.saveName}
        value={name}
        disabled={disabled}
        onChange={(e) => {
          setName(e.target.value);
          setDone(false);
        }}
      />
      <button type="submit" className={s.button} disabled={disabled || !name.trim()}>
        {f.save}
      </button>
      <span role="status" className={s.done}>
        {done ? f.saved : ''}
      </span>
    </form>
  );
}

function SizeField() {
  const f = t.search.filters;
  const id = useId();
  return (
    <div className={s.field}>
      <label className={s.label} htmlFor={id}>
        {f.size}
      </label>
      <select id={id} className={s.input} disabled aria-describedby={`${id}-hint`}>
        <option>{f.sizeAny}</option>
      </select>
      <span id={`${id}-hint`} className={s.hint}>
        {f.sizeHint}
      </span>
    </div>
  );
}

/** Keeps what is being typed (a trailing space, say) while the text it feeds is trimmed and re-read. */
function TextField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  if (value !== draft.trim()) setDraft(value);
  return (
    <label className={s.field}>
      <span className={s.label}>{label}</span>
      <input
        className={s.input}
        value={draft}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(e.target.value.trim());
        }}
      />
    </label>
  );
}

function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className={s.field}>
      <span className={s.label}>{label}</span>
      <input type="date" className={s.input} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function Select({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  children: React.ReactNode;
}) {
  return (
    <label className={s.field}>
      <span className={s.label}>{label}</span>
      <select className={s.input} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </label>
  );
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className={s.check}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
