import { Button } from '@plimail/ui';
import { type ReactNode, useEffect, useState } from 'react';
import { uuid } from '../app/uuid.ts';
import { IconAlert, IconLock, IconSignature } from '../screens/mail/safety/icons.tsx';
import type { Sign } from '../screens/mail/safety/Safety.tsx';
import s from './Pgp.module.css';
import { type PgpReading, type Plain, usePgpReading, type Verdict } from './reader.ts';
import { readerStrings } from './readerStrings.ts';

const r = readerStrings.reader;

const VERDICT: Record<Verdict, { label: string; text: (who: string) => string; tone: Sign['tone'] } | null> =
  {
    verified: { label: r.signedVerified, text: r.verifiedText, tone: 'signal' },
    good: { label: r.signedGood, text: r.goodText, tone: 'signal' },
    bad: { label: r.signedBad, text: () => r.badText, tone: 'warning' },
    unknown: { label: r.signedUnknown, text: () => r.unknownText, tone: 'advisory' },
    partial: { label: r.signedPartial, text: () => r.partialText, tone: 'advisory' },
    none: null,
  };

/** The plates beside the sender's name for an OpenPGP message: encrypted, and what its signature says. */
export function pgpSigns(reading: PgpReading): Sign[] {
  if (reading.kind === 'none') return [];
  const out: Sign[] = [];
  const who = (reading.kind === 'signed' ? reading.signer : reading.plain?.signer) ?? '';
  const verdict: Verdict | 'checking' | null =
    reading.kind === 'signed' ? reading.verdict : (reading.plain?.verdict ?? null);
  if (reading.kind === 'encrypted') {
    out.push({
      key: 'encrypted',
      tone: 'neutral',
      icon: <IconLock />,
      label:
        verdict && verdict !== 'checking' && verdict !== 'none' && verdict !== 'partial'
          ? r.encryptedSigned
          : r.encrypted,
      text: r.encryptedText,
    });
  }
  if (verdict && verdict !== 'checking') {
    const v = VERDICT[verdict];
    if (v) {
      out.push({
        key: 'signature',
        tone: v.tone,
        icon: verdict === 'bad' ? <IconAlert /> : <IconSignature />,
        label: v.label,
        text: v.text(who),
      });
    }
  }
  return out;
}

const fileSize = (n: number) =>
  n < 1024 ? `${n} o` : n < 1024 * 1024 ? `${Math.round(n / 1024)} Ko` : `${(n / 1024 / 1024).toFixed(1)} Mo`;

type FileLink = { key: string; filename: string; size: number; url: string };

function Files({ plain }: { plain: Plain }) {
  const [files, setFiles] = useState<FileLink[]>([]);
  useEffect(() => {
    const made = plain.opened.attachments.map((a) => ({
      key: uuid(),
      filename: a.filename,
      size: a.bytes.length,
      // Never typed by the sender: a decrypted HTML file opened inline would run in this origin.
      url: URL.createObjectURL(new Blob([a.bytes as BlobPart], { type: 'application/octet-stream' })),
    }));
    setFiles(made);
    return () => {
      for (const f of made) URL.revokeObjectURL(f.url);
    };
  }, [plain]);
  if (files.length === 0) return null;
  return (
    <ul className={s.files} aria-label={r.attachments}>
      {files.map((f) => (
        <li key={f.key}>
          <a className={s.file} href={f.url} download={f.filename}>
            {f.filename}
            <span className={s.fileSize}>{fileSize(f.size)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** The body of an encrypted message: the way to open it, then its text. Never HTML: only text reaches the page. */
export function PgpBody({ reading }: { reading: Extract<PgpReading, { kind: 'encrypted' }> }): ReactNode {
  const { phase, plain } = reading;
  return (
    <div className={s.pgpBody}>
      {phase === 'ready' && plain ? (
        <>
          <pre className={s.plain} data-pgp-plaintext>
            {plain.opened.text}
          </pre>
          <Files plain={plain} />
        </>
      ) : (
        <div className={s.locked} data-phase={phase}>
          <span className={s.lockIcon} aria-hidden="true">
            <IconLock />
          </span>
          <div className={s.lockText}>
            <p className={s.lockTitle}>{r.encryptedText}</p>
            {phase === 'noKey' && <p className={s.lockNote}>{r.noKey}</p>}
            {phase === 'failed' && (
              <p role="alert" className={s.lockNote}>
                {r.failed}
              </p>
            )}
          </div>
          {phase === 'checking' || phase === 'decrypting' ? (
            <span role="status" className={s.lockNote}>
              {r.decrypting}
            </span>
          ) : phase === 'noKey' ? null : (
            <Button variant="primary" onPress={reading.decrypt}>
              {r.unlockAction}
            </Button>
          )}
        </div>
      )}
      {reading.dialog}
    </div>
  );
}

/** What a message of the reading pane takes from OpenPGP: the plates beside the sender, and the body when it is not the server's. */
export type PgpPart = { signs: Sign[]; body: ReactNode | null };

/**
 * `usePgpReading` as a component, so that the reading pane loads the reader (OpenPGP, the keys, the unlock prompt)
 * only for a message the server recognized as OpenPGP, and not with the first screen.
 */
export function PgpHost({
  id,
  kind,
  from,
  children,
}: {
  id: string;
  kind: 'encrypted' | 'signed';
  from: string | null;
  children: (part: PgpPart) => ReactNode;
}) {
  const reading = usePgpReading(id, kind, from);
  let body: ReactNode | null = null;
  if (reading.kind === 'encrypted') body = <PgpBody reading={reading} />;
  else if (reading.kind === 'signed' && reading.text !== null)
    body = (
      <div className={s.pgpBody}>
        <pre className={s.plain} data-pgp-signed-text>
          {reading.text}
        </pre>
      </div>
    );
  return children({ signs: pgpSigns(reading), body });
}
