import { IconClose } from '@plimail/ui';
import { useState } from 'react';
import { t } from '../strings.ts';
import { ErrorText, IconButton, Panel, Row, TextButton } from './kit/Kit.tsx';
import { k } from './kit/strings.ts';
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

/** The senders and domains whose images always show (`imageWhitelist`): a button opens the list, each entry removable. */
export function ImageWhitelist() {
  const [open, setOpen] = useState(false);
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
    <>
      <Row label={t.images.trusted} info={t.images.trustedInfo}>
        <TextButton
          aria-label={`${t.images.trusted} (${entries.length})`}
          isDisabled={entries.length === 0}
          onPress={() => setOpen(true)}
        >
          {k.foldShow(entries.length)}
        </TextButton>
      </Row>
      <Panel open={open && entries.length > 0} title={t.images.trusted} onClose={() => setOpen(false)}>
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
      </Panel>
    </>
  );
}
