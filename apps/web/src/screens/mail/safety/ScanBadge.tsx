// The mark "Analysé par Plimail" leaves on an attachment: a seal on the chip's corner whose shape says how bad
// (a round dot to check, a diamond for danger) and whose fill says whether the bytes were read (hollow: only
// the name was). The reasons are its tooltip and its accessible name. A clean, read file gets a quiet check.
// It sits beside the chip, not inside it: the chip is a link or a button, which cannot hold another control.
import type { AttachmentScan } from '@plimail/contract';
import { Focusable, Tooltip, TooltipTrigger } from 'react-aria-components';
import b from './ScanBadge.module.css';
import { scanText } from './strings.ts';

/** The reasons of a scan in words, in the server's order; one a later server added has no words here. */
export function scanReasons(scan: Pick<AttachmentScan, 'reasons'>): string[] {
  return scan.reasons.flatMap((r) => scanText.reasons[r] ?? []);
}

/** An unknown verdict is said as the one to check: never as a file that is fine. */
const verdictText = (scan: AttachmentScan): string => scanText.verdict[scan.verdict] ?? scanText.verdict.warn;

/** The badge's accessible name: the verdict, the reasons, and that only the name was read when so. */
export function scanLabel(scan: AttachmentScan): string {
  const words = [...scanReasons(scan), ...(scan.scanned ? [] : [scanText.notScanned.replace(/\.$/, '')])];
  return scanText.badge(verdictText(scan), words.join(', '));
}

export function ScanBadge({
  scan,
  className,
}: {
  scan: AttachmentScan | null | undefined;
  className?: string;
}) {
  if (!scan) return null;
  const cls = className ? `${b.badge} ${className}` : b.badge;
  if (scan.verdict === 'ok' && scan.scanned)
    return (
      <span role="img" className={cls} data-scan="ok" aria-label={scanText.verdict.ok}>
        <svg viewBox="0 0 12 12" width={10} height={10} aria-hidden="true" focusable="false">
          <path d="m3 6.2 2 2 4-4.4" />
        </svg>
      </span>
    );
  return (
    <TooltipTrigger delay={200} closeDelay={0}>
      <Focusable>
        <button
          type="button"
          className={cls}
          data-scan={scan.verdict}
          data-scanned={scan.scanned}
          aria-label={scanLabel(scan)}
        >
          <span className={b.mark} aria-hidden="true" />
        </button>
      </Focusable>
      <Tooltip
        placement="top"
        offset={4}
        className={b.tooltip}
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <strong className={b.verdict} data-scan={scan.verdict}>
          {verdictText(scan)}
        </strong>
        {scan.reasons.length > 0 ? (
          <ul className={b.reasons}>
            {scanReasons(scan).map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        ) : null}
        {scan.scanned ? null : <span className={b.note}>{scanText.notScanned}</span>}
      </Tooltip>
    </TooltipTrigger>
  );
}
