import { Grid, Group } from '../kit/Kit.tsx';
import { DeleteAccount, RemoveMailAccount } from './Accounts.tsx';
import { ExportGroup } from './Export.tsx';
import { FullExport } from './FullExport.tsx';
import { ImportIcs, ImportVcf } from './ImportDav.tsx';
import { ImportMail } from './ImportMail.tsx';
import { d } from './strings.ts';

/** Réglages > Données: what leaves Plimail, what comes in, and how to leave. */
export function DataSection() {
  return (
    <Grid>
      <FullExport />
      <ExportGroup />
      <Group title={d.importTitle} info={d.importHint} wide>
        <ImportMail />
        <ImportIcs />
        <ImportVcf />
      </Group>
      <RemoveMailAccount />
      <DeleteAccount />
    </Grid>
  );
}
