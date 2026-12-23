// What a web page says about itself (the link previews of the team chat, specs/api/chat.md#link-previews): its
// `<title>` and its `<meta>` tags, and the text of an oEmbed quote. Only the tokenizer of parse5 runs, no tree is
// built, so the cost is linear whatever the markup nests. What comes out is text, entities decoded: it is never
// HTML again, and nothing of the page's markup is kept.
import { type Token, Tokenizer, TokenizerMode } from 'parse5';

export type PageMeta = {
  title: string | null;
  /** `property`, `name` or `itemprop` in lower case, to the first non-empty `content`. */
  meta: Map<string, string>;
};

/** Elements whose content is no markup: the tokenizer must be told, as a parser would tell it. */
const RAW: Record<string, (typeof TokenizerMode)[keyof typeof TokenizerMode]> = {
  title: TokenizerMode.RCDATA,
  textarea: TokenizerMode.RCDATA,
  style: TokenizerMode.RAWTEXT,
  xmp: TokenizerMode.RAWTEXT,
  iframe: TokenizerMode.RAWTEXT,
  noembed: TokenizerMode.RAWTEXT,
  noframes: TokenizerMode.RAWTEXT,
  script: TokenizerMode.SCRIPT_DATA,
};

type Handler = {
  start?: (name: string, attr: (name: string) => string | undefined) => void;
  end?: (name: string) => void;
  text?: (chars: string) => void;
};

function tokenize(html: string, on: Handler): void {
  const text = (t: Token.CharacterToken) => on.text?.(t.chars);
  const tokenizer = new Tokenizer(
    { sourceCodeLocationInfo: false },
    {
      onStartTag(t) {
        const raw = Object.hasOwn(RAW, t.tagName) ? RAW[t.tagName] : undefined;
        if (raw !== undefined) tokenizer.state = raw;
        on.start?.(t.tagName, (name) => t.attrs.find((a) => a.name === name)?.value);
      },
      onEndTag: (t) => on.end?.(t.tagName),
      onCharacter: text,
      onWhitespaceCharacter: text,
      onNullCharacter() {},
      onComment() {},
      onDoctype() {},
      onEof() {},
    },
  );
  tokenizer.write(html, true);
}

/** The title and the meta tags of a page (or of its beginning: a page cut short is read as far as it goes). */
export function readPageMeta(html: string): PageMeta {
  const meta = new Map<string, string>();
  let title: string | null = null;
  let inTitle = false;
  let inSvg = 0;
  tokenize(html, {
    start(name, attr) {
      if (name === 'svg') inSvg += 1;
      // The first title of the page, not the one of a drawing.
      if (name === 'title' && title === null && inSvg === 0) {
        inTitle = true;
        title = '';
      }
      if (name !== 'meta') return;
      const content = attr('content')?.trim();
      const key = (attr('property') ?? attr('name') ?? attr('itemprop'))?.trim().toLowerCase();
      if (content && key && !meta.has(key)) meta.set(key, content);
    },
    end(name) {
      if (name === 'title') inTitle = false;
      if (name === 'svg' && inSvg > 0) inSvg -= 1;
    },
    text(chars) {
      if (inTitle && title !== null) title += chars;
    },
  });
  return { title, meta };
}

/** The text of the first paragraph of an HTML fragment, `<br>` as a new line; empty without one. */
export function firstParagraphText(html: string): string {
  let state: 'before' | 'in' | 'after' = 'before';
  let out = '';
  tokenize(html, {
    start(name) {
      if (name === 'p') state = state === 'before' ? 'in' : 'after';
      else if (name === 'br' && state === 'in') out += '\n';
    },
    end(name) {
      if (name === 'p' && state === 'in') state = 'after';
    },
    text(chars) {
      if (state === 'in') out += chars;
    },
  });
  return out.trim();
}

/** The charset a page declares in its first bytes (`<meta charset>` or `http-equiv`), or null. */
export function declaredCharset(start: string): string | null {
  return /<meta[^>]{0,200}charset\s{0,5}=\s{0,5}["']?([\w-]{2,40})/i.exec(start)?.[1] ?? null;
}
