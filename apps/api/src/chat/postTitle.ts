// What a post is called in a list and at the top of the open post (specs/api/chat.md#the-title-of-a-post): one
// function, so every client shows the same. The real title, else the title a webhook gave (its card's), else the
// first line of the text without its Markdown, else the name of the first file.

export const HEADING_MAX = 80;
export const PREVIEW_MAX = 140;

/** More than a title and a preview ever show; keeps the patterns below fast on a hostile line. */
const LINE_MAX = 1000;

/** One line of Markdown as plain text: marks, heading and list signs, quote marks and link targets go. */
export function plainLine(line: string): string {
  return line
    .slice(0, LINE_MAX)
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d{1,9}[.)]\s+)+/, '')
    .replace(/^\s*(?:[-*_]\s*){3,}$/, '')
    .replace(/^\s*(?:```|~~~).*$/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])([*_])(\S(?:.*?\S)?)\2(?![\w*])/g, '$1$3')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cuts on a word at about `max` characters (never in a grapheme), with an ellipsis; `rest` is what was cut off. */
export function cutWords(text: string, max: number): { text: string; rest: string } {
  const chars = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(
    (s) => s.segment,
  );
  if (chars.length <= max) return { text, rest: '' };
  let end = max;
  while (end > max / 2 && chars[end] !== ' ') end -= 1;
  if (chars[end] !== ' ') end = max;
  const head = chars
    .slice(0, end)
    .join('')
    .replace(/[\s,;:.\-–—(]+$/, '');
  return { text: `${head}…`, rest: chars.slice(end).join('').trim() };
}

export type PostNaming = {
  title: string | null;
  /** The title a webhook gave (its card's), for a post made before it was stored as the title. */
  cardTitle: string | null;
  body: string;
  /** The name of the first file, for a post that is only files. */
  firstFile: string | null;
};

export type PostName = {
  /** Null when nothing names the post (a deleted one). */
  heading: string | null;
  /** The heading is the first line of the body: the open post does not repeat that line. */
  fromBody: boolean;
  /** Where the body goes on in the text once the heading line is left out (0: the whole text; a cut line stays). */
  bodyStart: number;
  /** One plain line of what follows the heading, never repeating it; empty when nothing does. */
  preview: string;
};

export function namePost(p: PostNaming): PostName {
  const lines = p.body.split(/\r?\n/);
  const real = p.title?.trim() || p.cardTitle?.trim() || null;
  let heading = real;
  let fromBody = false;
  let bodyStart = 0;
  let tail: string[] = lines;
  if (!heading) {
    let i = 0;
    let line = '';
    let end = 0;
    // Fenced code is skipped as a whole: its marks name nothing.
    let fence = false;
    let offset = 0;
    for (; i < lines.length; i += 1) {
      const raw = lines[i] as string;
      const lineEnd = offset + raw.length;
      const next = p.body.slice(lineEnd).match(/^\r?\n/)?.[0].length ?? 0;
      offset = lineEnd + next;
      end = offset;
      if (/^\s*(```|~~~)/.test(raw)) {
        fence = !fence;
        continue;
      }
      if (fence) continue;
      line = plainLine(raw);
      if (line) break;
    }
    if (line) {
      const cut = cutWords(line, HEADING_MAX);
      heading = cut.text;
      fromBody = true;
      if (!cut.rest && lines.slice(0, i).every((l) => !l.trim())) bodyStart = end;
      tail = [cut.rest, ...lines.slice(i + 1)];
    } else if (p.firstFile) {
      heading = p.firstFile;
    }
  }
  let preview = tail
    .map((l) => plainLine(l))
    .filter(Boolean)
    .join(' ')
    .trim();
  if (heading && !fromBody && preview.toLowerCase().startsWith(heading.toLowerCase())) {
    preview = preview.slice(heading.length).replace(/^[\s:–—\-.]+/, '');
  }
  preview = cutWords(preview, PREVIEW_MAX).text;
  return { heading, fromBody, bodyStart, preview };
}
