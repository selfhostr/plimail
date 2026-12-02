// The search text and the filter panel are two views of one string: the panel is `parseQuery(q)`, and a change
// in the panel is `buildQuery(filters)`. Everything the panel cannot express stays in `rest` and survives as is.
// Operators follow specs/api/mail-read.md#searchmessages.

export type Filters = {
  /** Free words, kept as typed. */
  text: string;
  from: string;
  to: string;
  subject: string;
  attachment: boolean;
  /** `is:unread` / `is:read`. */
  read: 'unread' | 'read' | null;
  starred: boolean;
  /** `in:<folder>`. */
  folder: string;
  /** `YYYY-MM-DD`, or empty. */
  after: string;
  before: string;
  /** Tokens the panel has no field for (negations, unknown operators, a second `from:`): kept verbatim. */
  rest: string[];
};

export const emptyFilters: Filters = {
  text: '',
  from: '',
  to: '',
  subject: '',
  attachment: false,
  read: null,
  starred: false,
  folder: '',
  after: '',
  before: '',
  rest: [],
};

/** Words and `name:value` / `name:"a b"` / `"a b"` tokens, quotes kept. */
export function tokenize(q: string): string[] {
  return q.match(/-?\w+:"[^"]*"|-?\w+:"[^"]*$|"[^"]*"|\S+/g) ?? [];
}

function unquote(v: string): string {
  return v.replaceAll('"', '').trim();
}

function quote(v: string): string {
  return /\s/.test(v) ? `"${v}"` : v;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseQuery(q: string): Filters {
  const f: Filters = { ...emptyFilters, rest: [] };
  const words: string[] = [];
  for (const token of tokenize(q)) {
    if (/^-\w+:/.test(token)) {
      f.rest.push(token);
      continue;
    }
    const m = /^(\w+):(.+)$/.exec(token);
    const name = m?.[1]?.toLowerCase();
    const value = unquote(m?.[2] ?? '');
    if (!m || !name) {
      words.push(token);
      continue;
    }
    const text = (key: 'from' | 'to' | 'subject' | 'folder') => {
      if (f[key]) f.rest.push(token);
      else f[key] = value;
    };
    if (name === 'from' || name === 'to' || name === 'subject') text(name);
    else if (name === 'in') text('folder');
    else if (name === 'has' && /^attachments?$/i.test(value)) f.attachment = true;
    else if (name === 'is' && value.toLowerCase() === 'starred') f.starred = true;
    else if (name === 'is' && (value.toLowerCase() === 'unread' || value.toLowerCase() === 'read')) {
      if (f.read) f.rest.push(token);
      else f.read = value.toLowerCase() as 'unread' | 'read';
    } else if ((name === 'after' || name === 'before') && DATE.test(value) && !f[name]) f[name] = value;
    else f.rest.push(token);
  }
  f.text = words.join(' ');
  return f;
}

export function buildQuery(f: Filters): string {
  const parts: string[] = [];
  if (f.text.trim()) parts.push(f.text.trim());
  if (f.from.trim()) parts.push(`from:${quote(f.from.trim())}`);
  if (f.to.trim()) parts.push(`to:${quote(f.to.trim())}`);
  if (f.subject.trim()) parts.push(`subject:${quote(f.subject.trim())}`);
  if (f.attachment) parts.push('has:attachment');
  if (f.read) parts.push(`is:${f.read}`);
  if (f.starred) parts.push('is:starred');
  if (f.folder.trim()) parts.push(`in:${quote(f.folder.trim())}`);
  if (f.after) parts.push(`after:${f.after}`);
  if (f.before) parts.push(`before:${f.before}`);
  parts.push(...f.rest);
  return parts.join(' ');
}

/** The number of conditions the panel shows as set, for the badge on its button. */
export function activeCount(f: Filters): number {
  return (
    [f.from, f.to, f.subject, f.folder, f.after, f.before].filter(Boolean).length +
    [f.attachment, f.starred, f.read !== null].filter(Boolean).length
  );
}

// --- Period ---

export type Period = 'any' | 'today' | '7d' | '30d' | 'custom';

export function isoDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function daysAgo(now: Date, n: number): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
  return isoDay(d);
}

/** The `after:` that a preset stands for. `before:` is not set: a preset runs up to now. */
export function periodStart(period: Exclude<Period, 'any' | 'custom'>, now: Date): string {
  return daysAgo(now, period === 'today' ? 0 : period === '7d' ? 7 : 30);
}

export function periodOf(f: Pick<Filters, 'after' | 'before'>, now: Date): Period {
  if (!f.after && !f.before) return 'any';
  if (f.before) return 'custom';
  for (const p of ['today', '7d', '30d'] as const) if (f.after === periodStart(p, now)) return p;
  return 'custom';
}

export function withPeriod(f: Filters, period: Period, now: Date): Filters {
  if (period === 'any') return { ...f, after: '', before: '' };
  if (period === 'custom') return { ...f, after: f.after || daysAgo(now, 7) };
  return { ...f, after: periodStart(period, now), before: '' };
}

// --- Terms to highlight ---

/** The words a result matched on: the free words and the values of `from:`, `to:` and `subject:`. */
export function highlightTerms(q: string): string[] {
  const f = parseQuery(q);
  const terms = [...f.text.split(/\s+/), ...[f.from, f.to, f.subject].flatMap((v) => v.split(/\s+/))];
  const negated = new Set(f.rest.filter((r) => r.startsWith('-')).map((r) => r.slice(1).toLowerCase()));
  return [
    ...new Set(
      terms
        .map((w) => unquote(w))
        .filter((w) => w.length > 1 && !w.startsWith('-') && !negated.has(w.toLowerCase())),
    ),
  ];
}

export type Piece = { text: string; match: boolean };

function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Cuts `text` where a term occurs (case and accents ignored, so "etude" marks "Étude"). */
export function highlight(text: string, terms: readonly string[]): Piece[] {
  const needles = terms.map(fold).filter(Boolean);
  if (needles.length === 0 || !text) return [{ text, match: false }];
  // Folding removes combining marks only, so a character keeps its index unless it was decomposed: fold per
  // character to keep the two strings aligned.
  const chars = [...text];
  const folded = chars.map((c) => fold(c) || c.toLowerCase());
  const flat = folded.join('');
  const owner: number[] = [];
  folded.forEach((f, i) => {
    for (let k = 0; k < f.length; k++) owner.push(i);
  });
  const marked = new Array<boolean>(chars.length).fill(false);
  for (const needle of needles) {
    for (let at = flat.indexOf(needle); at !== -1; at = flat.indexOf(needle, at + 1)) {
      for (let k = at; k < at + needle.length; k++) marked[owner[k] as number] = true;
    }
  }
  const pieces: Piece[] = [];
  chars.forEach((c, i) => {
    const last = pieces[pieces.length - 1];
    if (last && last.match === marked[i]) last.text += c;
    else pieces.push({ text: c, match: marked[i] as boolean });
  });
  return pieces;
}
