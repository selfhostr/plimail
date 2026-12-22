// What is pasted into the editor is cleaned before Tiptap reads it: office and web pages bring styles,
// classes, fonts, comments and conditional blocks that the message would otherwise carry. The HTML is
// parsed into an inert document (DOMParser runs no script and loads nothing); the editor's schema then
// keeps only what its bar can make.

import { INLINE_IMAGE_PATH } from '../../app/bodyRequest.ts';

const DROP =
  'script,style,meta,link,title,head,xml,template,iframe,object,embed,form,input,button,select,textarea,svg,math';
const UNWRAP = 'span,font,o\\:p,center,section,article,header,footer,main,aside,nav';
const KEEP_ATTRS: Record<string, readonly string[]> = { a: ['href'], img: ['src', 'alt'] };

function safeImageSrc(src: string): boolean {
  // The reading frame's pictures are addresses into this session (app/bodyRequest.ts): in a message that leaves
  // they would be broken images for the recipient, and they name this server.
  if (INLINE_IMAGE_PATH.test(src)) return false;
  return /^data:image\/(png|jpeg|gif|webp);base64,/i.test(src) || /^https:\/\//i.test(src);
}

export function cleanPastedHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = doc.body;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const c of comments) c.parentNode?.removeChild(c);
  for (const el of body.querySelectorAll(DROP)) el.remove();
  for (const el of [...body.querySelectorAll(UNWRAP)].reverse()) el.replaceWith(...el.childNodes);
  for (const el of body.querySelectorAll('*')) {
    const keep = KEEP_ATTRS[el.localName] ?? [];
    for (const attr of [...el.attributes]) if (!keep.includes(attr.name)) el.removeAttribute(attr.name);
    if (el.localName === 'img' && !safeImageSrc(el.getAttribute('src') ?? '')) el.remove();
    if (el.localName === 'a' && !/^(https?:|mailto:)/i.test(el.getAttribute('href') ?? '')) {
      el.removeAttribute('href');
    }
  }
  return body.innerHTML;
}
