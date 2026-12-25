import { Fragment, type ReactNode, useSyncExternalStore } from 'react';
import {
  currentLanguage,
  currentTimeFormat,
  subscribeLanguage,
  subscribeTimeFormat,
  textsEdition,
} from './core.ts';
import type { Language } from './languages.ts';

/** The language in force, re-rendering the caller when it changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribeLanguage, currentLanguage, currentLanguage);
}

/**
 * Remounts what it wraps when the language changes: the strings are read while rendering, and some components keep
 * what they computed from them (memoised labels, the router's titles), so one new render is not enough.
 */
export function LanguageRoot({ children }: { children: ReactNode }) {
  const clock = useSyncExternalStore(subscribeTimeFormat, currentTimeFormat, currentTimeFormat);
  const edition = useSyncExternalStore(subscribeLanguage, textsEdition, textsEdition);
  return <Fragment key={`${useLanguage()}:${clock}:${edition}`}>{children}</Fragment>;
}
