// The order each person gives the text teams and the voice rooms of their Messagerie column, by dragging a row, with
// Alt + arrows or with "Monter" / "Descendre" in the row's menu: kept in the `chatOrder` preference as `{ teams, rooms }`,
// lists of ids, so it follows the user from one device to the next and changes nothing for anybody else.
import { type DragEvent, type KeyboardEvent, useState } from 'react';
import { moveId } from '../../accounts/order.ts';
import { type Prefs, usePatchPreferences, usePreferencesQuery } from '../../settings/prefs.ts';

export type Section = 'teams' | 'rooms';
export type ChatOrder = Record<Section, string[]>;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x !== ''))] : [];

/** The stored preference, with anything that is not a list of ids left out. */
export function chatOrder(value: unknown): ChatOrder {
  const o = value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return { teams: strings(o.teams), rooms: strings(o.rooms) };
}

/**
 * `items` in the order the user gave: the listed ones first, as listed, then the others (a new one) in the order
 * they came. An id that is listed but not there any more is skipped.
 */
export function sortByOrder<T extends { id: string }>(items: readonly T[], order: readonly string[]): T[] {
  if (order.length === 0) return [...items];
  const rank = new Map(order.map((id, i) => [id, i]));
  const listed = items
    .filter((x) => rank.has(x.id))
    .sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
  return [...listed, ...items.filter((x) => !rank.has(x.id))];
}

/**
 * The section's list to store once `id` sits at index `to` among `shown` (the ids in the order displayed). `all` are
 * the ids that exist, in the user's order, the ones they hid included: a hidden one keeps its place, and all of them
 * are written, so they keep that order whatever the default becomes. Null when nothing changes.
 */
export function placeId(
  all: readonly string[],
  shown: readonly string[],
  id: string,
  to: number,
): string[] | null {
  const from = shown.indexOf(id);
  const moved = moveId(shown, from, to);
  if (from < 0 || moved.join() === shown.join()) return null;
  const inShown = new Set(shown);
  const next = moved.values();
  return all.map((x) => (inShown.has(x) ? (next.next().value ?? x) : x));
}

/** Writes the order of one section: the cache changes at once and goes back if the server refuses. */
export function useChannelOrder(section: Section) {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  const order = chatOrder(query.data?.chatOrder);
  return {
    stored: order[section],
    move: (all: readonly string[], shown: readonly string[], id: string, to: number): boolean => {
      const next = placeId(all, shown, id, to);
      if (!next) return false;
      patch.mutate({ chatOrder: { ...order, [section]: next } } satisfies Prefs);
      return true;
    },
  };
}

/**
 * The handlers of the rows of one section (spread on each row's `li`). `all` and `shown` as in `placeId`;
 * dragging is off (`enabled` false) while the list is filtered by a search. The drop mark is the `data-drop`
 * attribute (before or after), the dragged row has `data-dragging`.
 */
export function useSortable(
  section: Section,
  all: readonly string[],
  shown: readonly string[],
  enabled: boolean,
) {
  const order = useChannelOrder(section);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ id: string; after: boolean } | null>(null);
  const type = `application/x-plimail-chat-${section}`;
  const go = (id: string, to: number) => {
    if (!order.move(all, shown, id, to)) return;
    // The row moves in the DOM: its link gives the focus back, so the keys can go on.
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>(
          `[data-sort="${section}"][data-id="${CSS.escape(id)}"] a, [data-sort="${section}"][data-id="${CSS.escape(id)}"] button`,
        )
        ?.focus(),
    );
  };
  const end = () => {
    setDrag(null);
    setOver(null);
  };
  return {
    /** Moves `id` one place up (-1) or down (1). */
    step: (id: string, by: -1 | 1) => go(id, shown.indexOf(id) + by),
    /** Whether `id` has a place above (-1) or below (1). */
    can: (id: string, by: -1 | 1) => {
      const to = shown.indexOf(id) + by;
      return enabled && to >= 0 && to < shown.length;
    },
    row: (id: string) => ({
      'data-sort': section,
      'data-id': id,
      draggable: enabled || undefined,
      'data-dragging': drag === id ? '' : undefined,
      'data-drop': over?.id === id ? (over.after ? 'after' : 'before') : undefined,
      onDragStart: (e: DragEvent) => {
        if (!enabled) return;
        e.dataTransfer.setData(type, id);
        e.dataTransfer.effectAllowed = 'move';
        setDrag(id);
      },
      onDragEnd: end,
      onDragOver: (e: DragEvent) => {
        if (!enabled || !e.dataTransfer.types.includes(type)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        setOver({ id, after: e.clientY >= r.top + r.height / 2 });
      },
      onDragLeave: () => setOver((o) => (o?.id === id ? null : o)),
      onDrop: (e: DragEvent) => {
        if (!enabled || !e.dataTransfer.types.includes(type)) return;
        e.preventDefault();
        const dragged = e.dataTransfer.getData(type);
        const after = over?.id === id && over.after;
        end();
        const from = shown.indexOf(dragged);
        const slot = shown.indexOf(id) + (after ? 1 : 0);
        if (from >= 0) go(dragged, from < slot ? slot - 1 : slot);
      },
      onKeyDown: (e: KeyboardEvent) => {
        if (!enabled || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        go(id, shown.indexOf(id) + (e.key === 'ArrowUp' ? -1 : 1));
      },
    }),
  };
}
