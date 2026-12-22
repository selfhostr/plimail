// The server's `inlineImages=url` for the mocks: the `data:` pictures of a body become `/api/mail/inline/<hash>`
// addresses, one per picture whatever the mail, and the address answers with the picture (session cookie in the
// real server; the mock needs none).
import { HttpResponse, http } from 'msw';

const DATA = /data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=]+)/g;
const pictures = new Map<string, { type: string; base64: string }>();

function hashOf(base64: string): string {
  let h = 0;
  for (let i = 0; i < base64.length; i++) h = (Math.imul(h, 31) + base64.charCodeAt(i)) | 0;
  return `${(h >>> 0).toString(16).padStart(8, '0')}${base64.length.toString(16)}`;
}

export function withInlineUrls(html: string, wanted: boolean): string {
  if (!wanted) return html;
  return html.replace(DATA, (_all, type: string, base64: string) => {
    const hash = hashOf(base64);
    pictures.set(hash, { type, base64 });
    return `/api/mail/inline/${hash}?s=mock`;
  });
}

export const inlineImageHandlers = [
  http.get('*/api/mail/inline/:hash', ({ params }) => {
    const hit = pictures.get(String(params.hash));
    if (!hit) return HttpResponse.json({ error: 'Not found' }, { status: 404 });
    return new HttpResponse(
      Uint8Array.from(atob(hit.base64), (c) => c.charCodeAt(0)),
      {
        headers: { 'Content-Type': hit.type, 'Cache-Control': 'private, max-age=31536000, immutable' },
      },
    );
  }),
];
