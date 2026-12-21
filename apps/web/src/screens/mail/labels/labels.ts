// The user's labels, and putting them on mail. Labelling changes the cached rows at once; the server then
// says what it did: stored as an IMAP keyword, or refused (the folder cannot hold a keyword, the server did
// not confirm). A message the server did not label gets its old labels back, with a notice that says so.
import { ApiError, NetworkError, route } from '@plimail/client';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../../app/api.ts';
import { keys } from '../cache.ts';
import { notify } from '../Notices.tsx';
import { patchLabels } from './patch.ts';
import { lb } from './strings.ts';

export type MailLabel = { id: string; name: string; color: string; keyword: string; created_at: string };

export const labelsKey = ['labels.list'] as const;

/** The colours the label form offers; the server's own palette cycles through the same ones. */
export const LABEL_COLORS = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#14b8a6',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
] as const;

export const labelsQuery = () => ({
  queryKey: labelsKey,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.call(route('labels.list'), {}, { signal }),
  staleTime: 60_000,
});

export function useLabels() {
  return useQuery({ ...labelsQuery(), select: (d): MailLabel[] => d.labels });
}

/** The labels by id, for the chips. Empty until they load. */
export function useLabelMap(): ReadonlyMap<string, MailLabel> {
  const labels = useLabels().data;
  return new Map((labels ?? []).map((l) => [l.id, l]));
}

export type LabelChange = { add?: string[]; remove?: string[] };

function settle(qc: QueryClient, ids: string[]) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: keys.lists }),
    qc.invalidateQueries({ queryKey: keys.threads }),
    qc.invalidateQueries({ queryKey: ['search.messages'] }),
    ...ids.map((id) => qc.invalidateQueries({ queryKey: keys.message(id) })),
  ]).catch(() => {});
}

function failureText(err: unknown): string {
  if (err instanceof NetworkError) return lb.errors.network;
  return lb.errors.apply;
}

export function useLabelActions() {
  const qc = useQueryClient();

  /**
   * Adds and removes labels on messages. Resolves once the server answered; never throws (a failure is a
   * notice and the rows go back as they were).
   */
  const apply = async (ids: string[], change: LabelChange, names: ReadonlyMap<string, MailLabel>) => {
    const add = change.add ?? [];
    const remove = change.remove ?? [];
    if (ids.length === 0 || add.length + remove.length === 0) return;
    const undo = patchLabels(qc, ids, change);
    try {
      const res = await api.call(route('labels.apply'), { body: { ids, add, remove } });
      const failed = new Set(res.failed.map((f) => f.id));
      if (failed.size > 0) {
        // Only those messages go back; the others keep what the server did. The settle below reads them again
        // anyway, for a message whose addition went through and whose removal did not.
        patchLabels(qc, [...failed], { add: remove, remove: add });
        const unsupported = res.failed.filter((f) => f.reason === 'unsupported').length;
        notify(
          unsupported === failed.size ? lb.errors.unsupported(unsupported) : lb.errors.applySome(failed.size),
        );
      } else {
        const one = add.length + remove.length === 1 ? (names.get(add[0] ?? remove[0] ?? '') ?? null) : null;
        notify(
          one ? (add.length > 0 ? lb.done.added(one.name) : lb.done.removed(one.name)) : lb.done.many,
          'info',
        );
      }
    } catch (err) {
      undo();
      notify(err instanceof ApiError && err.status === 404 ? lb.errors.apply : failureText(err));
    } finally {
      await settle(qc, ids);
    }
  };

  /** Puts `labelId` on the messages when one of them lacks it, takes it off when all have it. */
  const toggle = (
    entries: ReadonlyArray<{ id: string; labels?: readonly string[] | undefined }>,
    labelId: string,
    names: ReadonlyMap<string, MailLabel>,
  ) => {
    const allHave = entries.length > 0 && entries.every((e) => e.labels?.includes(labelId));
    return apply(
      entries.map((e) => e.id),
      allHave ? { remove: [labelId] } : { add: [labelId] },
      names,
    );
  };

  return { apply, toggle };
}

export type LabelActions = ReturnType<typeof useLabelActions>;
