// Prints one message through a hidden frame that holds only the message (printDocument.ts), so the browser
// prints its sheet and not the app. Resolves once the print dialog is closed; rejects when the body cannot
// be read.
import { renderUrl } from '../BodyFrame.tsx';
import {
  buildConversationDocument,
  buildPrintDocument,
  fillBodies,
  type PrintHeader,
  type PrintLabels,
  type Rendered,
  splitRendered,
} from './printDocument.ts';

/** Images wait this long at most: a slow one prints as a hole rather than holding the dialog back. */
const IMAGES_WAIT_MS = 8000;

function imagesLoaded(bodies: ShadowRoot[]): Promise<void> {
  const pending = bodies.flatMap((b) => [...b.querySelectorAll('img')]).filter((img) => !img.complete);
  if (pending.length === 0) return Promise.resolve();
  const all = Promise.all(
    pending.map(
      (img) =>
        new Promise<void>((resolve) => {
          img.addEventListener('load', () => resolve(), { once: true });
          img.addEventListener('error', () => resolve(), { once: true });
        }),
    ),
  );
  return Promise.race([all.then(() => undefined), new Promise<void>((r) => setTimeout(r, IMAGES_WAIT_MS))]);
}

async function rendered(id: string) {
  const res = await fetch(renderUrl(id, 'light', false, false), { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`render ${res.status}`);
  return splitRendered(new DOMParser().parseFromString(await res.text(), 'text/html'));
}

export async function printMail(id: string, header: PrintHeader, labels: PrintLabels): Promise<void> {
  const body = await rendered(id);
  return printSrcdoc(buildPrintDocument(header, labels), [body]);
}

/** The messages of a conversation, oldest first, on one sheet. Rejects when one body cannot be read. */
export async function printConversation(
  subject: string,
  labels: PrintLabels,
  messages: { id: string; header: PrintHeader }[],
): Promise<void> {
  const bodies = await Promise.all(messages.map((m) => rendered(m.id)));
  return printSrcdoc(
    buildConversationDocument(
      subject,
      labels,
      messages.map((m) => m.header),
    ),
    bodies,
  );
}

async function printSrcdoc(srcdoc: string, bodies: Rendered[]): Promise<void> {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  // Laid out at the width of A4 but out of sight. No script can run in it; `allow-modals` is for the print call.
  frame.setAttribute('sandbox', 'allow-same-origin allow-modals');
  frame.style.cssText =
    'position:fixed;left:-10000px;top:0;width:210mm;height:297mm;border:0;visibility:hidden';
  frame.srcdoc = srcdoc;
  const loaded = new Promise<void>((resolve) =>
    frame.addEventListener('load', () => resolve(), { once: true }),
  );
  document.body.append(frame);
  try {
    await loaded;
    const win = frame.contentWindow;
    const doc = frame.contentDocument;
    if (!win || !doc) throw new Error('print frame missing');
    await imagesLoaded(fillBodies(doc, bodies));
    await new Promise<void>((resolve) => {
      win.addEventListener('afterprint', () => resolve(), { once: true });
      win.focus();
      win.print();
      // A browser that never says afterprint must not leave the frame behind forever.
      setTimeout(resolve, 10 * 60_000);
    });
  } finally {
    frame.remove();
  }
}
