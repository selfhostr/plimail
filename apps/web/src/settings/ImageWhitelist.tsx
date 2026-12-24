import { IconClose } from '@plimail/ui';
import { t } from '../strings.ts';
import { Empty, ErrorText, Group, IconButton, Manage, Row } from './kit/Kit.tsx';
import { type Prefs, usePatchPreferences, usePreferencesQuery } from './prefs.ts';

type Whitelist = NonNullable<Prefs['imageWhitelist']>;

/** What the previous app kept: lists as typed (case, spaces, `@domain`), so what is shown is cleaned the same way. */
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

/** The senders and domains whose images always show (`imageWhitelist`), each removable. */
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
    <Manage label={t.images.trusted}>
      <Group title={t.images.trusted} bare>
        {entries.length === 0 && <Empty>{t.images.trustedNone}</Empty>}
        {entries.map((e) => (
          <Row
            key={`${e.kind}:${e.value}`}
            label={e.value}
            hint={e.kind === 'domains' ? t.images.trustedDomain : t.images.trustedAddress}
          >
            <IconButton
              aria-label={t.images.remove(e.value)}
              icon={<IconClose size="sm" />}
              onPress={() => remove(e.kind, e.value)}
            />
          </Row>
        ))}
        {patch.isError ? <ErrorText>{t.images.removeError}</ErrorText> : null}
      </Group>
    </Manage>
  );
}
