import { useSyncExternalStore } from 'react';
import { currentLanguage, subscribeLanguage } from './core.ts';
import type { Language } from './languages.ts';

/** The language in force, re-rendering the caller when it changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribeLanguage, currentLanguage, currentLanguage);
}
