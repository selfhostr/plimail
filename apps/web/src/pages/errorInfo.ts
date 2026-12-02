// What an error page shows and what its report holds. Nothing private: no error message (it may quote a
// subject or an address), no query string, no ids from the path. Only the kind, the screen, frames of code.
import { WEB_VERSION } from './version.ts';

export type ErrorInfo = {
  id: string;
  kind: string;
  where: string;
  version: string;
  frames: string[];
};

export function newErrorId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  return `E-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** `/mail/<id>/INBOX` becomes `/mail`: the first segment, and `/settings/<section>`. */
export function screenOf(pathname: string): string {
  const [first, second] = pathname.split('/').filter(Boolean);
  if (!first) return '/';
  return first === 'settings' && second ? `/settings/${second.replace(/[^a-z-]/g, '')}` : `/${first}`;
}

/** `at fn (https://host/assets/x.js:1:2)` becomes `fn x.js:1:2`: no host, no query. */
export function framesOf(stack: string | undefined, max = 5): string[] {
  if (!stack) return [];
  const out: string[] = [];
  for (const line of stack.split('\n')) {
    const m = /^\s*at\s+(?:(.+?)\s+\()?(?:.*\/)?([^/\s)?]+?)(?:\?[^:)]*)?:(\d+):(\d+)\)?\s*$/.exec(line);
    if (m) out.push(`${m[1] ?? '<anonymous>'} ${m[2]}:${m[3]}:${m[4]}`);
    if (out.length >= max) break;
  }
  return out;
}

export function collectInfo(error: unknown, pathname = window.location.pathname): ErrorInfo {
  const e = error instanceof Error ? error : null;
  return {
    id: newErrorId(),
    kind: e?.name && /^\w+$/.test(e.name) ? e.name : 'Error',
    where: screenOf(pathname),
    version: WEB_VERSION,
    frames: framesOf(e?.stack),
  };
}

export function reportText(i: ErrorInfo): string {
  return [
    `id: ${i.id}`,
    `type: ${i.kind}`,
    `screen: ${i.where}`,
    `web: ${i.version}`,
    `browser: ${navigator.userAgent}`,
    ...i.frames.map((f) => `  at ${f}`),
  ].join('\n');
}
