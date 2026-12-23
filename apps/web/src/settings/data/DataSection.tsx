import { useState } from 'react';
import { t } from '../../strings.ts';
import { Grid, Group, MenuButton, Panel, Row } from '../kit/Kit.tsx';
import { DeleteAccount } from './Accounts.tsx';
import { CalendarExport, ContactsExport, MailExport, SettingsExport } from './Export.tsx';
import { FullExport } from './FullExport.tsx';
import { ImportIcs, ImportVcf } from './ImportDav.tsx';
import { ImportMail } from './ImportMail.tsx';
import { d } from './strings.ts';

const exports = {
  all: { label: d.allTitle, Body: FullExport },
  mail: { label: d.mailExport, Body: MailExport },
  calendar: { label: d.calendarExport, Body: CalendarExport },
  contacts: { label: d.contactsExport, Body: ContactsExport },
  settings: { label: d.settingsExport, Body: SettingsExport },
};
const imports = {
  mail: { label: d.mailImport, Body: ImportMail },
  ics: { label: d.icsImport, Body: ImportIcs },
  vcf: { label: d.vcfImport, Body: ImportVcf },
};

type Open = { kind: 'export'; id: keyof typeof exports } | { kind: 'import'; id: keyof typeof imports };

/** Comptes > Données: one menu to export, one to import (each item opens its own dialog), and leaving Plimail. */
export function DataSection() {
  const [open, setOpen] = useState<Open | null>(null);
  const current =
    open?.kind === 'export' ? exports[open.id] : open?.kind === 'import' ? imports[open.id] : null;
  const Body = current?.Body;
  return (
    <Grid>
      <Group title={t.parts.data}>
        <Row label={d.dataTitle}>
          <MenuButton
            label={d.exportTitle}
            actions={(Object.keys(exports) as (keyof typeof exports)[]).map((id) => ({
              id,
              label: exports[id].label,
              onAction: () => setOpen({ kind: 'export', id }),
            }))}
          />
          <MenuButton
            label={d.importTitle}
            actions={(Object.keys(imports) as (keyof typeof imports)[]).map((id) => ({
              id,
              label: imports[id].label,
              onAction: () => setOpen({ kind: 'import', id }),
            }))}
          />
        </Row>
        <DeleteAccount />
      </Group>
      <Panel open={current != null} title={current?.label ?? ''} onClose={() => setOpen(null)}>
        {Body && <Body />}
      </Panel>
    </Grid>
  );
}
