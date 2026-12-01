// A message whose only body is a text/calendar part (an Outlook "forward meeting") would show raw VCALENDAR
// source. This renders a readable card instead: what, when, where, who, then the description. The HTML goes
// through the normal sanitizer like any other email HTML.

interface Prop {
  value: string;
  params: Record<string, string>;
}

function unfold(raw: string): string[] {
  const lines: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const last = lines.length - 1;
    if ((line.startsWith(' ') || line.startsWith('\t')) && last >= 0) lines[last] += line.slice(1);
    else lines.push(line);
  }
  return lines;
}

/** Splits `NAME;P=v:value`; separators inside quotes (TZID="(UTC-05:00) Eastern") do not count. */
function parseLine(line: string): { name: string; params: Record<string, string>; value: string } | null {
  const segments: string[] = [];
  let from = 0;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    if (quoted || (c !== ';' && c !== ':')) continue;
    segments.push(line.slice(from, i));
    from = i + 1;
    if (c === ':') {
      const [name = '', ...rest] = segments;
      const params: Record<string, string> = {};
      for (const p of rest) {
        const eq = p.indexOf('=');
        if (eq > 0) params[p.slice(0, eq).trim().toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
      }
      return { name: name.trim().toUpperCase(), params, value: line.slice(from) };
    }
  }
  return null;
}

/** RFC 5545 TEXT in one pass, so an escaped backslash before "n" stays a backslash and an n. */
const unescapeText = (v: string): string =>
  v.replace(/\\([nN;,])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const DATE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2}))?/;

function time(h: number, m: number): string {
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** The wall-clock value as written (the TZID is appended by the caller); a trailing Z is UTC. */
function formatDate(value: string): string {
  const m = DATE.exec(value);
  if (!m) return value;
  const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const date = day.toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
  if (m[4] === undefined) return date;
  return `${date}, ${time(Number(m[4]), Number(m[5]))}${/Z$/i.test(value) ? ' UTC' : ''}`;
}

/** A date-only DTEND is exclusive: the last day shown is the one before it. */
function previousDay(value: string): string {
  const m = DATE.exec(value);
  if (!m) return value;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) - 1))
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, '');
}

const METHOD_LABELS: Record<string, string> = {
  REQUEST: 'Meeting invitation',
  CANCEL: 'Meeting cancelled',
  REPLY: 'Meeting response',
};

function whenOf(start: Prop | undefined, end: Prop | undefined): string {
  if (!start?.value) return '';
  let when = formatDate(start.value);
  const s = DATE.exec(start.value);
  const e = DATE.exec(end?.value ?? '');
  if (end && s && e && s[4] === undefined && e[4] === undefined) {
    const last = previousDay(end.value);
    if (last > start.value.slice(0, 8)) when += ` – ${formatDate(last)}`;
  } else if (end?.value) {
    const sameDay = start.value.slice(0, 8) === end.value.slice(0, 8);
    when +=
      sameDay && e?.[4] !== undefined
        ? ` – ${time(Number(e[4]), Number(e[5]))}`
        : ` – ${formatDate(end.value)}`;
  }
  const tzid = (start.params.TZID ?? '').trim();
  if (tzid) when += tzid.startsWith('(') ? ` ${tzid}` : ` (${tzid})`;
  return when;
}

/** The first VEVENT of an iCalendar text as `{ html, text }`, or null when it is not a usable VCALENDAR. */
export function renderCalendarInvite(ics: string): { html: string; text: string } | null {
  if (!/BEGIN:VCALENDAR/i.test(ics)) return null;

  const props = new Map<string, Prop>();
  let method = '';
  let inEvent = false;
  let done = false;
  let nested = 0; // sub-components (VALARM) inside the event
  for (const line of unfold(ics)) {
    const prop = parseLine(line);
    if (!prop) continue;
    const { name, params, value } = prop;
    if (name === 'BEGIN' || name === 'END') {
      const component = value.trim().toUpperCase();
      if (component === 'VEVENT') {
        if (name === 'BEGIN') {
          if (done) break;
          inEvent = true;
        } else if (inEvent) {
          inEvent = false;
          done = true;
        }
        nested = 0;
      } else if (inEvent) nested = Math.max(0, nested + (name === 'BEGIN' ? 1 : -1));
      continue;
    }
    if (!inEvent) {
      if (name === 'METHOD' && !method) method = value.trim().toUpperCase();
      continue;
    }
    // A VALARM's DESCRIPTION is usually just "REMINDER"; in the event itself the first one wins.
    if (nested > 0 || props.has(name)) continue;
    props.set(name, { value, params });
  }
  if (!done) return null;

  const get = (n: string) => props.get(n);
  const summary = unescapeText(get('SUMMARY')?.value ?? '').trim();
  const location = unescapeText(get('LOCATION')?.value ?? '').trim();
  const organizerName = unescapeText(get('ORGANIZER')?.params.CN ?? '').trim();
  const organizerMail = (get('ORGANIZER')?.value ?? '').replace(/^mailto:/i, '').trim();
  const organizer = organizerName
    ? organizerMail
      ? `${organizerName} <${organizerMail}>`
      : organizerName
    : organizerMail;

  const methodLabel = METHOD_LABELS[method] ?? '';
  const rows: [string, string][] = [];
  const when = whenOf(get('DTSTART'), get('DTEND'));
  if (when) rows.push(['When', when]);
  if (location) rows.push(['Where', location]);
  if (organizer) rows.push(['Organizer', organizer]);
  if (!summary && rows.length === 0) return null;

  const card =
    '<div style="border:1px solid #d0d0d0;border-radius:8px;padding:12px 16px;margin:0 0 16px;font-family:sans-serif">' +
    (methodLabel
      ? `<div style="font-size:12px;color:#777;margin-bottom:4px">${escapeHtml(methodLabel)}</div>`
      : '') +
    (summary
      ? `<div style="font-size:16px;font-weight:600;margin-bottom:8px">${escapeHtml(summary)}</div>`
      : '') +
    rows
      .map(([k, v]) => `<div style="font-size:13px;margin:2px 0"><b>${k}:</b> ${escapeHtml(v)}</div>`)
      .join('') +
    '</div>';

  // Outlook's HTML form of the description, when it ships one.
  const alt = get('X-ALT-DESC');
  const altHtml =
    alt && (alt.params.FMTTYPE ?? '').toLowerCase() === 'text/html' ? unescapeText(alt.value).trim() : '';
  const description = unescapeText(get('DESCRIPTION')?.value ?? '').trim();
  const bodyHtml =
    altHtml ||
    (description
      ? `<div style="font-family:sans-serif;font-size:13px;white-space:pre-wrap">${escapeHtml(description)}</div>`
      : '');
  const text = [methodLabel, summary, ...rows.map(([k, v]) => `${k}: ${v}`), '', description]
    .filter(Boolean)
    .join('\n');
  return { html: card + bodyHtml, text };
}
