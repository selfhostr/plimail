import { useState } from 'react';
import { TextButton } from '../kit/Kit.tsx';
import s from './Security.module.css';
import { sec } from './strings.ts';

const t = sec.totp;
const r = sec.recovery;

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <TextButton
      onPress={async () => {
        setCopied(await copy(text));
      }}
    >
      {copied ? t.copied : label}
    </TextButton>
  );
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** The codes of a set shown once, with the two ways of keeping them: copy, or a .txt file. */
export function RecoveryCodesView({ codes }: { codes: readonly string[] }) {
  return (
    <>
      <ul aria-label={r.codesLabel} className={s.codes}>
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className={s.actions}>
        <CopyButton text={codes.join('\n')} label={r.copy} />
        <TextButton onPress={() => download(r.file, `${codes.join('\n')}\n`)}>{r.download}</TextButton>
      </div>
    </>
  );
}
