import { IconButton, IconClose } from '@plimail/ui';
import { t } from '../strings.ts';
import s from './ImageWhitelist.module.css';
import { type Prefs, usePatchPreferences, usePreferencesQuery } from './prefs.ts';

type Whitelist = NonNullable<Prefs['imageWhitelist']>;

/** What MailFlow kept: lists as typed (case, spaces, `@domain`), so what is shown is cleaned the same way. */
function clean(list: string[] | undefined, domain: boolean): string[] {
  const seen = new Set<string>();
  for (const raw of list ?? []) {
    const v = String(raw)
      .trim()
      .toLowerCase()
      .replace(domain ? /^[@.]+/ : /^$/, '');
    if (v) seen.add(v);
  }
  return [...seen];
}

/** The senders and domains whose images always show (`imageWhitelist`), each one removable. */
export function ImageWhitelist() {
  const prefs = usePreferencesQuery();
  const patch = usePatchPreferences();
  const stored = prefs.data?.imageWhitelist;
  const entries = [
    ...clean(stored?.addresses, false).map((value) => ({ kind: 'addresses' as const, value })),
    ...clean(stored?.domains, true).map((value) => ({ kind: 'domains' as const, value })),
  ];
  const remove = (kind: 'addresses' | 'domains', value: string) => {
    const next: Whitelist = {
      addresses: clean(stored?.addresses, false),
      domains: clean(stored?.domains, true),
    };
    next[kind] = (next[kind] ?? []).filter((v) => v !== value);
    patch.mutate({ imageWhitelist: next });
  };
  return (
    <section className={s.box} aria-label={t.images.trusted}>
      <h3 className={s.title}>{t.images.trusted}</h3>
      {entries.length === 0 ? (
        <p className={s.empty}>{t.images.trustedEmpty}</p>
      ) : (
        <ul className={s.list}>
          {entries.map((e) => (
            <li key={`${e.kind}:${e.value}`} className={s.item}>
              <span className={s.kind}>
                {e.kind === 'domains' ? t.images.trustedDomain : t.images.trustedAddress}
              </span>
              <span className={s.value}>{e.value}</span>
              <IconButton
                aria-label={t.images.remove(e.value)}
                icon={<IconClose size="sm" />}
                onPress={() => remove(e.kind, e.value)}
              />
            </li>
          ))}
        </ul>
      )}
      {patch.isError ? (
        <p role="alert" className={s.error}>
          {t.images.removeError}
        </p>
      ) : null}
    </section>
  );
}
