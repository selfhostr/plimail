import { ApiError, route } from '@plimail/client';
import { useRef, useState } from 'react';
import { api } from '../../app/api.ts';
import { ErrorText, List, Note, PrimaryButton, Row, Status, TextButton } from '../kit/Kit.tsx';
import s from './Data.module.css';
import { type MboxMessage, readMbox, toBase64 } from './mbox.ts';
import { Controls, Progress, pick, Select, useAccountFolders, whyFailed } from './parts.tsx';
import { d } from './strings.ts';

const BATCH_MESSAGES = 50;
const BATCH_BYTES = 4 * 1024 * 1024;

type Preview = {
  total: number;
  noId: number;
  fileDuplicates: number;
  /** Message-IDs the folder already holds, or null when the server could not say. */
  known: Set<string> | null;
  knownCount: number;
};

type Outcome = { status: 'imported' | 'skipped' | 'failed'; error?: string; subject: string };

type Phase = 'idle' | 'reading' | 'ready' | 'importing' | 'done';

async function checkKnown(accountId: string, folder: string, ids: string[]): Promise<Set<string> | null> {
  const known = new Set<string>();
  try {
    for (let i = 0; i < ids.length; i += 500) {
      const r = await api.call(route('mailTransfer.check'), {
        body: { accountId, folder, messageIds: ids.slice(i, i + 500) },
      });
      for (const id of r.known) known.add(id);
    }
  } catch {
    return null;
  }
  return known;
}

export function ImportMail() {
  const [acc, setAcc] = useState('');
  const [folder, setFolder] = useState('');
  const f = useAccountFolders(acc);
  const path = pick(folder, f.folders);
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [outcomes, setOutcomes] = useState<Map<number, Outcome>>(new Map());
  const [error, setError] = useState<string | null>(null);
  // The run that is current: a new file or a new folder invalidates the one in flight.
  const run = useRef(0);

  async function scan(chosen: File, account: string, dest: string) {
    const token = ++run.current;
    setPhase('reading');
    setError(null);
    setOutcomes(new Map());
    try {
      const seen = new Set<string>();
      let total = 0;
      let noId = 0;
      let fileDuplicates = 0;
      for await (const m of readMbox(chosen)) {
        total++;
        if (!m.messageId) noId++;
        else if (seen.has(m.messageId)) fileDuplicates++;
        else seen.add(m.messageId);
      }
      if (token !== run.current) return;
      const known = total > 0 && dest ? await checkKnown(account, dest, [...seen]) : null;
      if (token !== run.current) return;
      setPreview({ total, noId, fileDuplicates, known, knownCount: known?.size ?? 0 });
      setPhase('ready');
    } catch {
      if (token !== run.current) return;
      setError(d.networkError);
      setPhase('idle');
    }
  }

  async function send(only: Set<number> | null) {
    if (!file || !preview) return;
    const token = ++run.current;
    setPhase('importing');
    setError(null);
    const account = f.account;
    const dest = path;
    const results = new Map(outcomes);
    if (only) for (const i of only) results.delete(i);
    else results.clear();
    const publish = () => setOutcomes(new Map(results));
    const seen = new Set<string>();
    let batch: { index: number; m: MboxMessage }[] = [];
    let bytes = 0;

    async function flush() {
      if (batch.length === 0) return;
      const sending = batch;
      batch = [];
      bytes = 0;
      try {
        const r = await api.call(route('mailTransfer.import'), {
          body: {
            accountId: account,
            folder: dest,
            messages: sending.map((x) => ({ raw: toBase64(x.m.raw) })),
          },
        });
        const byPos = new Map(r.results.map((o) => [o.index, o]));
        sending.forEach((x, pos) => {
          const o = byPos.get(pos);
          results.set(x.index, {
            status: o?.status ?? 'failed',
            subject: x.m.subject,
            ...(o ? (o.error ? { error: o.error } : {}) : { error: d.batchFailed }),
          });
        });
      } catch (err) {
        // The whole batch is marked, never silently dropped; a retry is safe, the server skips what it has.
        const why = err instanceof ApiError ? whyFailed(err) : d.batchFailed;
        for (const x of sending) results.set(x.index, { status: 'failed', error: why, subject: x.m.subject });
      }
      publish();
    }

    try {
      let index = 0;
      for await (const m of readMbox(file)) {
        index++;
        if (token !== run.current) return;
        const duplicate = m.messageId !== null && seen.has(m.messageId);
        if (m.messageId) seen.add(m.messageId);
        if (only && !only.has(index)) continue;
        if (duplicate || (m.messageId !== null && preview.known?.has(m.messageId))) {
          results.set(index, { status: 'skipped', subject: m.subject });
          continue;
        }
        // A batch stays under BATCH_BYTES, or holds one larger message alone: the server takes 35 MB a request.
        if (batch.length > 0 && bytes + m.raw.length > BATCH_BYTES) await flush();
        batch.push({ index, m });
        bytes += m.raw.length;
        if (batch.length >= BATCH_MESSAGES || bytes >= BATCH_BYTES) await flush();
      }
      await flush();
    } catch {
      setError(d.networkError);
    }
    if (token !== run.current) return;
    publish();
    setPhase('done');
  }

  const counts = { imported: 0, skipped: 0, failed: 0 };
  for (const o of outcomes.values()) counts[o.status]++;
  const failures = [...outcomes.entries()].filter(([, o]) => o.status === 'failed');
  const toImport = preview ? preview.total - preview.fileDuplicates - preview.knownCount : 0;
  const busy = phase === 'reading' || phase === 'importing';
  const processed = outcomes.size;

  return (
    <>
      <Row label={d.mailImport} info={d.importHint} stacked>
        <Controls>
          <Select
            label={d.destAccount}
            value={f.account}
            onChange={(v) => {
              setAcc(v);
              setPhase('idle');
              setPreview(null);
            }}
            options={f.accounts}
            disabled={busy}
          />
          <Select
            label={d.destFolder}
            value={path}
            onChange={(v) => {
              setFolder(v);
              setPhase('idle');
              setPreview(null);
            }}
            options={f.folders}
            disabled={busy}
          />
        </Controls>
      </Row>
      <Row label={d.pickFile}>
        <input
          type="file"
          accept=".mbox,.mbx,application/mbox,text/plain"
          aria-label={`${d.pickFile} : ${d.mailImport}`}
          className={s.file}
          disabled={busy || path === ''}
          onChange={(e) => {
            const chosen = e.target.files?.[0] ?? null;
            setFile(chosen);
            setPreview(null);
            setOutcomes(new Map());
            if (chosen) void scan(chosen, f.account, path);
            else setPhase('idle');
          }}
        />
      </Row>
      {phase === 'reading' && <Note>{d.reading}</Note>}
      {preview && (phase === 'ready' || phase === 'importing' || phase === 'done') && (
        <div className={s.preview} role="status" aria-live="polite">
          {preview.total === 0 ? (
            <p>{d.previewEmpty}</p>
          ) : (
            <>
              <p className={s.previewMain}>{d.previewCount(preview.total)}</p>
              <ul className={s.previewList}>
                <li>{preview.known ? d.previewKnown(preview.knownCount) : d.previewUnchecked}</li>
                {preview.fileDuplicates > 0 && <li>{d.previewFileDup(preview.fileDuplicates)}</li>}
                {preview.noId > 0 && <li>{d.previewNoId(preview.noId)}</li>}
                {preview.known && <li>{d.previewToImport(Math.max(0, toImport))}</li>}
              </ul>
            </>
          )}
        </div>
      )}
      {preview && preview.total > 0 && phase === 'ready' && (
        <Row label={d.mailImport}>
          <PrimaryButton onPress={() => void send(null)}>{d.importAction}</PrimaryButton>
        </Row>
      )}
      {phase === 'importing' && (
        <div>
          <Progress label={d.importProgressLabel} value={processed} max={preview?.total ?? 0} />
          <p className={s.progressText}>{d.importing(processed, preview?.total ?? 0)}</p>
        </div>
      )}
      {phase === 'done' && (
        <Row label={d.importDone(counts.imported, counts.skipped, counts.failed)}>
          <Status tone={counts.failed > 0 ? 'bad' : 'ok'} text>
            {counts.failed > 0 ? d.importFailures : d.importFinished}
          </Status>
          {counts.failed > 0 && (
            <TextButton onPress={() => void send(new Set(failures.map(([i]) => i)))}>
              {d.retryFailed}
            </TextButton>
          )}
        </Row>
      )}
      {failures.length > 0 && phase !== 'importing' && (
        <List label={d.importFailures}>
          {failures.slice(0, 200).map(([i, o]) => (
            <li key={i} className={s.failure}>
              {d.failureRow(i, o.subject, o.error ?? '')}
            </li>
          ))}
        </List>
      )}
      {error && <ErrorText>{error}</ErrorText>}
    </>
  );
}
