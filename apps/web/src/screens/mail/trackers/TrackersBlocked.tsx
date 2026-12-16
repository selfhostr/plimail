// The trackers the server kept from the reader (open-tracking images, tracking links), at the top of a mail:
// quiet, as the paperclip beside it, and only when there were some.
import { IconShieldCheck } from '../safety/icons.tsx';
import { tr } from './strings.ts';
import c from './TrackersBlocked.module.css';

export type TrackerCounts = {
  trackersBlocked?: number;
  trackersBlockedByKind?: { pixels: number; links: number };
};

/** The split, kind by kind, leaving out a kind with none; empty when the server did not send it. */
export function trackerDetails(body: TrackerCounts): string {
  const kind = body.trackersBlockedByKind;
  if (!kind) return '';
  return [kind.pixels > 0 ? tr.pixels(kind.pixels) : '', kind.links > 0 ? tr.links(kind.links) : '']
    .filter(Boolean)
    .join(', ');
}

/** "3 traceurs bloqués", the split and why in its title (and for screen readers); nothing at 0. */
export function TrackersBlocked({ body }: { body: TrackerCounts | null }) {
  const n = body?.trackersBlocked ?? 0;
  if (n <= 0 || !body) return null;
  const details = trackerDetails(body);
  const title = details ? `${details}. ${tr.why}` : tr.why;
  return (
    <span className={c.trackers} title={title} data-trackers={n}>
      <IconShieldCheck />
      {tr.count(n)}
      <span className={c.srOnly}>, {title}</span>
    </span>
  );
}
