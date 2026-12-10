import { locale } from '../i18n/core.ts';

/** The language in force for `Intl`, with Swiss conventions (date and number formats) when it is French. */
export function swissLocale(): string {
  const l = locale();
  return l === 'fr' ? 'fr-CH' : l;
}
