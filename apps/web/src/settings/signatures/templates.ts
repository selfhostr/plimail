// The reply templates: reusable texts kept with the preferences (`replyTemplates`), inserted from the composer.
import { useMemo } from 'react';
import { usePatchPreferences, usePreferencesQuery } from '../prefs.ts';

export type Template = { id: string; name: string; html: string };

/** The limit the server holds the list to. */
export const TEMPLATES_MAX = 50;

export function useTemplates() {
  const query = usePreferencesQuery();
  const patch = usePatchPreferences();
  const list = useMemo<Template[]>(() => query.data?.replyTemplates ?? [], [query.data?.replyTemplates]);
  return {
    query,
    patch,
    list,
    /** The whole list goes back: the server replaces it as a whole. */
    write: (next: Template[], onSuccess?: () => void) =>
      patch.mutate({ replyTemplates: next }, onSuccess ? { onSuccess } : undefined),
  };
}

/** Adds the template, or replaces the one with its id. */
export function upsert(list: readonly Template[], t: Template): Template[] {
  return list.some((x) => x.id === t.id) ? list.map((x) => (x.id === t.id ? t : x)) : [...list, t];
}
