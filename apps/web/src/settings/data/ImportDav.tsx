import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, useCalendars } from '../../app/api.ts';
import { useAddressBooks } from '../kit/addressBooks.ts';
import { ErrorText, List, PrimaryButton, Row, Status } from '../kit/Kit.tsx';
import s from './Data.module.css';
import { Controls, pick, Select, whyFailed } from './parts.tsx';
import { dRoute } from './routes.ts';
import { d } from './strings.ts';

const MAX_BYTES = 25 * 1024 * 1024;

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
  send: (
    destination: string,
    text: string,
  ) => Promise<{ imported: number; skipped: number; failed: { uid: string | null; error: string }[] }>;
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
    if (file.size > MAX_BYTES) return setProblem(d.tooBig);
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
          <Status tone={r.failed.length > 0 ? 'bad' : 'ok'} text>
            {d.davResult(r.imported, r.skipped, r.failed.length)}
          </Status>
          {r.failed.length > 0 && (
            <List label={d.importFailures}>
              {r.failed.slice(0, 200).map((x, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the server may send no uid
                <li key={i} className={s.failure}>
                  {x.uid ? `${x.uid} : ` : ''}
                  {x.error}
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
  return (
    <DavImport
      label={d.icsImport}
      info={d.icsImportHint}
      destLabel={d.destCalendar}
      destinations={(calendars.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
      accept=".ics,text/calendar"
      looksRight={(t) => /^\s*BEGIN:VCALENDAR/i.test(t)}
      notRight={d.notIcs}
      send={(id, ics) => api.call(dRoute('calendar.importIcs'), { params: { id }, body: { ics } })}
    />
  );
}

export function ImportVcf() {
  const books = useAddressBooks();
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
      send={(id, vcf) => api.call(dRoute('addressBooks.importVcf'), { params: { id }, body: { vcf } })}
    />
  );
}
