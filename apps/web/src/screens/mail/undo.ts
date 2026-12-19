// The last action of the mail screen, and how to take it back (Ctrl+Z or the "Annuler" bar).
//
// Flag changes (read, star) go to the server at once; their undo sends the opposite. Archive, move and
// delete to the trash are held for `UNDO_MS` before they reach the server: until then the message is only
// hidden, and undoing shows it again without any server call. A message moved on the server takes a new
// row id, so taking a move back afterwards would mean finding it again; holding it is simpler and safer.
// Permanent deletes are confirmed first and are never held nor undoable.
//
// The store lives outside React: an action held in one folder still commits after the screen moved to
// another one, and its bar follows.
import { useEffect, useSyncExternalStore } from 'react';
import { t } from '../../strings.ts';
import { closeSlot, showToast } from '../../toast/store.ts';

export const UNDO_MS = 6000;

export type UndoOffer = {
  id: number;
  /** What was done, e.g. "Mail archivé." */
  label: string;
};

type Held = {
  ids: string[];
  revert: () => void;
  commit: () => Promise<void>;
  timer: ReturnType<typeof setTimeout>;
};

type Slot = { offer: UndoOffer; undo: () => void; held: Held | null };

/** The "Annuler" bar is on (Réglages > Courrier). Off, an action is applied at once and nothing is offered. */
let notices = true;

export function setUndoNotices(on: boolean) {
  notices = on;
}

let slot: Slot | null = null;
let nextId = 1;
/**
 * Messages whose removal is held: lists drop them even if a refetch brings them back. The value is the folder an
 * archived or moved one goes to, which an open conversation shows it under; none for one that is deleted.
 */
export type Hidden = ReadonlyMap<string, string | undefined>;
let hidden: Hidden = new Map();
const listeners = new Set<() => void>();

const UNDO_SLOT = 'undo';
/** The offer the notice on screen was made for: the notice follows `slot`, whoever changed it. */
let shown = 0;

/** The undo notice is the view of `slot`: it shows its offer, with its clock, and goes when the slot does. */
function syncNotice() {
  const offer = slot?.offer;
  if (!offer) {
    shown = 0;
    closeSlot(UNDO_SLOT);
    return;
  }
  if (offer.id === shown) return;
  shown = offer.id;
  showToast({
    slot: UNDO_SLOT,
    text: offer.label,
    ms: UNDO_MS,
    progress: true,
    actions: [{ label: t.messages.undo, run: () => void undoLast() }],
    close: { label: t.messages.dismiss },
    onEnd: (why) => {
      // The bar ran out or was closed: a held action goes to the server. Undone, replaced or gone: already settled.
      if ((why === 'expired' || why === 'closed') && slot?.offer.id === offer.id) dismissUndo();
    },
  });
}

function emit() {
  syncNotice();
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setHidden(next: Hidden) {
  hidden = next;
  emit();
}

function unhide(ids: string[]) {
  const next = new Map(hidden);
  for (const id of ids) next.delete(id);
  setHidden(next);
}

/** Sends a held action now. Its ids stay hidden until the server answered and the lists were refetched. */
function release(held: Held) {
  clearTimeout(held.timer);
  void held.commit().finally(() => unhide(held.ids));
}

function replace(next: Slot | null) {
  const previous = slot;
  slot = next;
  if (previous?.held) release(previous.held);
  emit();
}

/** An action already sent: `undo` sends its opposite. */
export function offerUndo(label: string, undo: () => void) {
  if (!notices) return;
  const id = nextId++;
  replace({ offer: { id, label }, undo, held: null });
  setTimeout(() => {
    if (slot?.offer.id !== id) return;
    slot = null;
    emit();
  }, UNDO_MS);
}

/**
 * An action held back: `apply` changes the cache at once, `commit` sends it after `UNDO_MS` (or as soon as
 * another action, the page hiding, or closing the bar lets it go), `revert` undoes `apply`. `commit` handles
 * its own failure (puts the messages back and says why).
 */
export function holdAction(opts: {
  label: string;
  ids: string[];
  /** Where the messages go, by id, when the action files them somewhere; filled by `apply`. */
  landing?: ReadonlyMap<string, string>;
  apply: () => void;
  revert: () => void;
  commit: () => Promise<void>;
}) {
  opts.apply();
  const hide = () =>
    setHidden(new Map([...hidden, ...opts.ids.map((id) => [id, opts.landing?.get(id)] as const)]));
  if (!notices) {
    // No bar, so no undo: the action goes to the server now, its messages hidden until it is done.
    hide();
    void opts.commit().finally(() => unhide(opts.ids));
    return;
  }
  hide();
  const id = nextId++;
  const held: Held = {
    ids: opts.ids,
    revert: opts.revert,
    commit: opts.commit,
    timer: setTimeout(() => {
      if (slot?.offer.id !== id) return;
      // Sent: there is nothing left to take back.
      slot = null;
      release(held);
      emit();
    }, UNDO_MS),
  };
  replace({
    offer: { id, label: opts.label },
    held,
    undo: () => {
      clearTimeout(held.timer);
      held.revert();
      unhide(held.ids);
    },
  });
}

/** Takes the last action back. False when there is nothing to undo. */
export function undoLast(): boolean {
  const current = slot;
  if (!current) return false;
  if (current.held) clearTimeout(current.held.timer);
  slot = null;
  current.undo();
  emit();
  return true;
}

/** Closes the bar; a held action goes to the server now. */
export function dismissUndo() {
  replace(null);
}

/** Sends a held action now (the page is being hidden or left). */
export function flushHeld() {
  if (!slot?.held) return;
  const held = slot.held;
  slot = null;
  release(held);
  emit();
}

/** Forgets everything without sending what is held. For tests. */
export function resetUndo() {
  if (slot?.held) clearTimeout(slot.held.timer);
  slot = null;
  hidden = new Map();
  emit();
}

export function useHiddenIds(): Hidden {
  return useSyncExternalStore(
    subscribe,
    () => hidden,
    () => hidden,
  );
}

/** Ctrl+Z (Cmd+Z) anywhere but in a field undoes; a hidden page sends what is held. */
export function useUndoKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey)) return;
      if (e.key !== 'z' && e.key !== 'Z') return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable]') || target?.isContentEditable)
        return;
      if (undoLast()) e.preventDefault();
    };
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushHeld();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flushHeld);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flushHeld);
    };
  }, []);
}
