// The posts of a posts channel as React elements, from the parser the server shares (@plimail/contract/chat-markdown):
// never HTML, so raw HTML in the text is text, and a link keeps its href only when it is http, https or mailto.
import { type Block, type Inline, parseBlocks } from '@plimail/contract/chat-markdown';
import { createElement, type ReactNode } from 'react';
import s from './Chat.module.css';

function renderInline(nodes: readonly Inline[]): ReactNode[] {
  return nodes.map((n, i) => {
    const key = i;
    switch (n.t) {
      case 'text':
        return n.text;
      case 'br':
        return <br key={key} />;
      case 'code':
        return (
          <code key={key} className={s.mdCode}>
            {n.text}
          </code>
        );
      case 'strong':
        return <strong key={key}>{renderInline(n.children)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(n.children)}</em>;
      case 'del':
        return <del key={key}>{renderInline(n.children)}</del>;
      case 'link':
        return (
          <a key={key} href={n.href} target="_blank" rel="noopener noreferrer" className={s.mdLink}>
            {renderInline(n.children)}
          </a>
        );
      default:
        return null;
    }
  });
}

function renderBlocks(blocks: readonly Block[]): ReactNode[] {
  return blocks.map((b, i) => {
    const key = i;
    switch (b.t) {
      case 'p':
        return <p key={key}>{renderInline(b.children)}</p>;
      case 'h':
        return createElement(
          `h${Math.min(6, b.level + 2)}`,
          { key, className: s.mdHeading, 'data-level': b.level },
          renderInline(b.children),
        );
      case 'code':
        return (
          <pre key={key} className={s.mdPre}>
            <code>{b.text}</code>
          </pre>
        );
      case 'quote':
        return (
          <blockquote key={key} className={s.mdQuote}>
            {renderBlocks(b.children)}
          </blockquote>
        );
      case 'list': {
        const Tag = b.ordered ? 'ol' : 'ul';
        return (
          <Tag key={key} className={s.mdList}>
            {b.items.map((item, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the items of one text never move
              <li key={j}>{renderBlocks(item)}</li>
            ))}
          </Tag>
        );
      }
      case 'hr':
        return <hr key={key} className={s.mdRule} />;
      default:
        return null;
    }
  });
}

/** The text as Markdown. */
export function Markdown({ text }: { text: string }) {
  return <div className={s.markdown}>{renderBlocks(parseBlocks(text))}</div>;
}
