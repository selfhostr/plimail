// Écrire in a window of its own. The floating window saves its draft, then opens `/compose?k=<key>`; the new
// window asks this one (its `opener`, same origin) for the draft, and this one lets go of it, so that only one
// of them ever writes to the saved copy. A reload of the new window has no opener to ask: the draft is in
// the Drafts folder.
import { uuid } from '../../app/uuid.ts';
import type { ComposeDraft } from './draft.ts';

type Handoff = () => Promise<ComposeDraft | null>;
const handoffs = new Map<string, Handoff>();

declare global {
  interface Window {
    __plimailCompose?: (key: string) => Promise<ComposeDraft | null>;
  }
}

/** Called by the window that gives its draft away. Returns the address of the new window. */
export function offerDraft(handoff: Handoff): string {
  const key = uuid();
  handoffs.set(key, handoff);
  window.__plimailCompose = async (k) => {
    const take = handoffs.get(k);
    if (!take) return null;
    handoffs.delete(k);
    return take();
  };
  return `/compose?k=${encodeURIComponent(key)}`;
}

/** In the new window: the draft of its opener; null once that one is gone (a reload). */
export async function receiveDraft(key: string): Promise<ComposeDraft | null> {
  try {
    return (await window.opener?.__plimailCompose?.(key)) ?? null;
  } catch {
    return null;
  }
}
