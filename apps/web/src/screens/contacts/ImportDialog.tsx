import { Button } from '@plimail/ui';
import { useState } from 'react';
import { t } from '../../strings.ts';
import s from './Dialogs.module.css';
import { Sheet } from './Dialogs.tsx';

const c = t.contactsPage;

/** Reads a .vcf file and hands its text over; the server parses it and reports how many cards it took. */
export function ImportDialog({
  busy,
  error,
  onImport,
  onClose,
}: {
  busy: boolean;
  /** The HTTP status of the failed import, 0 when there was none. */
  error: number | null;
  onImport: (vcf: string) => void;
  onClose: () => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [empty, setEmpty] = useState(false);
  return (
    <Sheet title={c.importTitle} onClose={onClose}>
      <p className={s.text}>{c.importBody}</p>
      <label className={s.label}>
        {c.importFile}
        <input
          className={s.input}
          type="file"
          accept=".vcf,text/vcard,text/x-vcard"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null);
            setEmpty(false);
          }}
        />
      </label>
      {empty && (
        <p role="alert" className={s.error}>
          {c.importNone}
        </p>
      )}
      {error !== null && (
        <p role="alert" className={s.error}>
          {error === 409
            ? c.importBusy
            : error === 429
              ? c.importLimited
              : error === 502 || error === 503
                ? c.importServer
                : c.importFailed}
        </p>
      )}
      <div className={s.actions}>
        <Button onPress={onClose}>{c.form.cancel}</Button>
        <Button
          variant="primary"
          isDisabled={busy}
          onPress={async () => {
            if (!file) return setEmpty(true);
            onImport(await file.text());
          }}
        >
          {c.importGo}
        </Button>
      </div>
    </Sheet>
  );
}
