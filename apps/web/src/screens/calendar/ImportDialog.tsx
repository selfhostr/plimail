import { ApiError, isSwitchedOff } from '@plimail/client';
import { useEffect, useRef, useState } from 'react';
import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import { useCalendars } from '../../app/api.ts';
import { plainMessage } from '../../app/plain/plain.ts';
import { plain } from '../../app/plain/strings.ts';
import d from './CalendarManage.module.css';
import { writeError } from './errors.ts';
import { looksLikeIcs, MAX_ICS_BYTES, readText, useImportIcs } from './icsQueries.ts';
import type { ImportReportT } from './localRoutes.ts';
import { ti } from './moreStrings.ts';
import { browserZone, dayLong, parseIsoDay, timeLabel, wall } from './zone.ts';

export type ImportSource =
  | { kind: 'file' }
  /** A part of a mail, read from its attachment URL. */
  | { kind: 'attachment'; url: string; filename: string };

function importError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 413) return ti.tooBig;
    if (err.status === 403) return ti.readOnly;
    if (isSwitchedOff(err)) return ti.writesOff;
    if (err.status === 400) return ti.notIcs;
    if (err.status === 502) return ti.unreachable;
  }
  return writeError(err);
}

function when(start: string, allDay: boolean): string {
  if (allDay) {
    const day = parseIsoDay(start);
    return day ? dayLong(day) : start;
  }
  const at = new Date(start);
  if (Number.isNaN(at.getTime())) return start;
  return `${dayLong(wall(at, browserZone()).day)}, ${timeLabel(at, browserZone())}`;
}

const SHOWN = 8;

/**
 * Brings the events of an .ics file into a calendar: the file is read here, the server says what it holds (how many
 * events, which ones it already has by UID) before anything is written, and what was done after.
 */
export function ImportDialog({
  source,
  calendarId,
  close,
}: {
  source: ImportSource;
  /** The calendar to start with. */
  calendarId?: string;
  close: () => void;
}) {
  const calendars = useCalendars().data ?? [];
  const writable = calendars.filter((c) => !c.readOnly && !c.ignored);
  const [target, setTarget] = useState(calendarId ?? '');
  const chosen = writable.some((c) => c.id === target) ? target : (writable[0]?.id ?? '');
  const [text, setText] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>(source.kind === 'attachment' ? source.filename : '');
  const [preview, setPreview] = useState<ImportReportT | null>(null);
  const [result, setResult] = useState<ImportReportT | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(source.kind === 'attachment');
  const run = useImportIcs();
  // The answer of an older preview must not replace the one of the calendar now chosen.
  const latest = useRef(0);

  const accept = (content: string) => {
    if (content.length > MAX_ICS_BYTES) return setError(ti.tooBig);
    if (!looksLikeIcs(content)) return setError(ti.notIcs);
    setError(null);
    setText(content);
  };

  // An attachment is read as the dialog opens.
  const url = source.kind === 'attachment' ? source.url : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads the attachment once
  useEffect(() => {
    if (!url) return;
    let alive = true;
    fetch(url, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
      .then((content) => {
        if (!alive) return;
        setLoading(false);
        accept(content);
      })
      .catch(() => {
        if (!alive) return;
        setLoading(false);
        setError(ti.readFailed);
      });
    return () => {
      alive = false;
    };
  }, [url]);

  // The preview, again whenever the file or the calendar changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `run` is a stable mutation
  useEffect(() => {
    if (text === null || !chosen) return;
    const mine = ++latest.current;
    setPreview(null);
    setError(null);
    run.mutate(
      { calendarId: chosen, ics: text, dryRun: true },
      {
        onSuccess: (report) => mine === latest.current && setPreview(report),
        onError: (err) => mine === latest.current && setError(importError(err)),
      },
    );
  }, [text, chosen]);

  const confirm = () => {
    if (text === null || !chosen) return;
    setError(null);
    run.mutate(
      { calendarId: chosen, ics: text, dryRun: false },
      { onSuccess: setResult, onError: (err) => setError(importError(err)) },
    );
  };

  const title = source.kind === 'attachment' ? ti.attachmentTitle(source.filename) : ti.importTitle;
  const toCreate = preview?.created ?? 0;

  return (
    <ModalOverlay
      className={d.overlay}
      isOpen
      isDismissable
      onOpenChange={(open) => {
        if (!open) close();
      }}
      UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
    >
      <Modal className={`${d.modal} ${d.wide}`}>
        <Dialog aria-label={result ? ti.reportTitle : title} className={d.dialog}>
          <div className={d.form}>
            <Heading slot="title" className={d.title}>
              {result ? ti.reportTitle : title}
            </Heading>

            {result ? (
              <section aria-label={ti.reportTitle} className={d.section}>
                <p className={d.hint}>
                  {[
                    ti.created(result.created),
                    result.skipped > 0 ? ti.skipped(result.skipped) : '',
                    result.failed.length > 0 ? ti.failed(result.failed.length) : '',
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  .
                </p>
                {result.failed.length > 0 && (
                  <>
                    <h3 className={d.sectionTitle}>{ti.failedList}</h3>
                    <ul className={d.people}>
                      {result.failed.map((f) => (
                        <li key={`${f.summary}-${f.reason}`} className={d.personName}>
                          <span>{f.summary}</span>
                          <span className={d.muted}>{plainMessage(f.reason) ?? plain.eventUnknown}</span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            ) : (
              <>
                {source.kind === 'file' && (
                  <label className={d.field}>
                    <span>{ti.file}</span>
                    <input
                      className={d.input}
                      type="file"
                      accept=".ics,.ical,text/calendar"
                      onChange={(e) => {
                        const file = e.currentTarget.files?.[0];
                        if (!file) return;
                        setFileName(file.name);
                        setPreview(null);
                        setText(null);
                        if (file.size > MAX_ICS_BYTES) return setError(ti.tooBig);
                        readText(file).then(accept, () => setError(ti.readFailed));
                      }}
                    />
                  </label>
                )}
                {loading && <p className={d.hint}>{ti.reading}</p>}

                {writable.length === 0 ? (
                  <p role="alert" className={d.error}>
                    {ti.noWritable}
                  </p>
                ) : (
                  <label className={d.field}>
                    <span>{ti.calendar}</span>
                    <select
                      className={d.input}
                      value={chosen}
                      onChange={(e) => setTarget(e.currentTarget.value)}
                    >
                      {writable.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.displayName ?? c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {text !== null && !preview && !error && <p className={d.hint}>{ti.previewing}</p>}
                {preview && (
                  <section aria-label={fileName || title} className={d.section}>
                    <p className={d.hint}>
                      {preview.total === 0
                        ? ti.empty
                        : preview.created === 0
                          ? ti.nothing
                          : ti.summary(preview.total, preview.created, preview.skipped)}
                    </p>
                    {preview.items.length > 0 && (
                      <ul className={d.people}>
                        {preview.items.slice(0, SHOWN).map((i) => (
                          <li key={i.uid} className={d.person}>
                            <span className={d.personName}>
                              <span>{i.summary}</span>
                              <span className={d.muted}>
                                {when(i.start, i.allDay)}
                                {i.recurring ? `, ${ti.recurring}` : ''}
                              </span>
                            </span>
                            {i.duplicate && <span className={d.tag}>{ti.duplicate}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                    {preview.total > SHOWN && <p className={d.muted}>{ti.more(preview.total - SHOWN)}</p>}
                  </section>
                )}
              </>
            )}

            {error && (
              <p role="alert" className={d.error}>
                {error}
              </p>
            )}
            <div className={d.buttons}>
              {!result && (
                <AriaButton
                  className={d.primary}
                  isDisabled={!preview || toCreate === 0 || run.isPending}
                  onPress={confirm}
                >
                  {ti.confirm(toCreate)}
                </AriaButton>
              )}
              <AriaButton className={d.button} onPress={close}>
                {result ? ti.close : ti.cancel}
              </AriaButton>
            </div>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
