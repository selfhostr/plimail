import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useCalendars } from '../../app/api.ts';
import { plainMessage } from '../../app/plain/plain.ts';
import { plain } from '../../app/plain/strings.ts';
import { MAX_ICS_BYTES, useImportIcs } from '../../screens/calendar/icsQueries.ts';
import { useImportContacts } from '../../screens/contacts/queries.ts';
import { useAddressBooks } from '../kit/addressBooks.ts';
import { ErrorText, List, PrimaryButton, Row, Status } from '../kit/Kit.tsx';
import s from './Data.module.css';
import { Controls, pick, Select, whyFailed } from './parts.tsx';
import { d } from './strings.ts';

/** What an import did. The server says why an event was refused, and only how many cards were. */
type Result = { imported: number; skipped: number; failed: number; why: string[] };

/** One import of a text file (iCalendar or vCard) into a destination. */
function DavImport({
  label,
  info,
  destLabel,
  destinations,
  accept,
  looksRight,
  notRight,
  send,
}: {
  label: string;
  info: string;
  destLabel: string;
  destinations: readonly { value: string; label: string }[];
  accept: string;
  looksRight: (text: string) => boolean;
  notRight: string;
  send: (destination: string, text: string) => Promise<Result>;
}) {
  const [dest, setDest] = useState('');
  const id = pick(dest, destinations);
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const run = useMutation({ mutationFn: () => send(id, text ?? '') });

  async function choose(file: File | undefined) {
    run.reset();
    setText(null);
    setProblem(null);
    if (!file) return;
    // The server takes this much of either.
    if (file.size > MAX_ICS_BYTES) return setProblem(d.tooBig);
    const content = await file.text();
    if (looksRight(content)) setText(content);
    else setProblem(notRight);
  }

  const r = run.data;
  return (
    <>
      <Row label={label} info={info} stacked>
        <Controls>
          <Select label={destLabel} value={id} onChange={setDest} options={destinations} />
        </Controls>
      </Row>
      <Row label={d.pickFile}>
        <Controls>
          <input
            ref={input}
            type="file"
            accept={accept}
            aria-label={`${d.pickFile} : ${label}`}
            className={s.file}
            disabled={run.isPending || id === ''}
            onChange={(e) => void choose(e.target.files?.[0])}
          />
          <PrimaryButton
            isDisabled={text === null || id === '' || run.isPending}
            onPress={() => run.mutate()}
            aria-label={`${d.importAction} : ${label}`}
          >
            {run.isPending ? d.importRunning : d.importAction}
          </PrimaryButton>
        </Controls>
      </Row>
      {problem && <ErrorText>{problem}</ErrorText>}
      {run.isError && <ErrorText>{whyFailed(run.error)}</ErrorText>}
      {r && (
        <>
          <Status tone={r.failed > 0 ? 'bad' : 'ok'} text>
            {d.davResult(r.imported, r.skipped, r.failed)}
          </Status>
          {r.why.length > 0 && (
            <List label={d.importFailures}>
              {r.why.slice(0, 200).map((x, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: two events may fail with the same words
                <li key={i} className={s.failure}>
                  {x}
                </li>
              ))}
            </List>
          )}
        </>
      )}
    </>
  );
}

export function ImportIcs() {
  const calendars = useCalendars();
  const importIcs = useImportIcs();
  return (
    <DavImport
      label={d.icsImport}
      info={d.icsImportHint}
      destLabel={d.destCalendar}
      destinations={(calendars.data ?? [])
        .filter((c) => !c.readOnly && !c.ignored)
        .map((c) => ({ value: c.id, label: c.name }))}
      accept=".ics,text/calendar"
      looksRight={(t) => /^\s*BEGIN:VCALENDAR/i.test(t)}
      notRight={d.notIcs}
      send={async (calendarId, ics) => {
        const r = await importIcs.mutateAsync({ calendarId, ics, dryRun: false });
        return {
          imported: r.created,
          skipped: r.skipped,
          failed: r.failed.length,
          why: r.failed.map((f) => {
            const why = plainMessage(f.reason) ?? plain.eventUnknown;
            return f.summary ? `${f.summary} : ${why}` : why;
          }),
        };
      }}
    />
  );
}

export function ImportVcf() {
  const books = useAddressBooks();
  const importContacts = useImportContacts();
  return (
    <DavImport
      label={d.vcfImport}
      info={d.vcfImportHint}
      destLabel={d.destBook}
      destinations={(books.data ?? [])
        .filter((b) => !b.readOnly)
        .map((b) => ({ value: b.id, label: b.name }))}
      accept=".vcf,text/vcard,text/x-vcard"
      looksRight={(t) => /^\s*BEGIN:VCARD/i.test(t)}
      notRight={d.notVcf}
      send={async (bookId, vcf) => ({ ...(await importContacts.mutateAsync({ bookId, vcf })), why: [] })}
    />
  );
}
