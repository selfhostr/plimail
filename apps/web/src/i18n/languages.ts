// The languages the web app can speak. French is the source language and English is kept complete (a test
// fails when an English key is missing); the others start from the strings the former Plimail already had
// and are marked "to review" until a native speaker has gone through them.

export type Language = 'fr' | 'en' | 'de' | 'es' | 'it' | 'pt-BR' | 'pl' | 'cs' | 'ru' | 'ko' | 'zh-CN';

export type LanguageInfo = {
  code: Language;
  /** The BCP 47 tag handed to `Intl` and to `<html lang>`. */
  tag: string;
  /** The name of the language in that language: what the picker shows. */
  name: string;
  /** `complete`: every key is translated (a typed tree, checked by tsc and a test). `review`: partly machine-carried, a native speaker has not read it. */
  status: 'complete' | 'review';
};

export const LANGUAGES: readonly LanguageInfo[] = [
  { code: 'fr', tag: 'fr', name: 'Français', status: 'complete' },
  { code: 'en', tag: 'en-GB', name: 'English', status: 'complete' },
  { code: 'de', tag: 'de', name: 'Deutsch', status: 'complete' },
  { code: 'es', tag: 'es', name: 'Español', status: 'review' },
  { code: 'it', tag: 'it', name: 'Italiano', status: 'complete' },
  { code: 'pt-BR', tag: 'pt-BR', name: 'Português (Brasil)', status: 'review' },
  { code: 'pl', tag: 'pl', name: 'Polski', status: 'review' },
  { code: 'cs', tag: 'cs', name: 'Čeština', status: 'review' },
  { code: 'ru', tag: 'ru', name: 'Русский', status: 'review' },
  { code: 'ko', tag: 'ko', name: '한국어', status: 'review' },
  { code: 'zh-CN', tag: 'zh-CN', name: '简体中文', status: 'review' },
];

export const DEFAULT_LANGUAGE: Language = 'fr';

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && LANGUAGES.some((l) => l.code === value);
}

/** A stored value as a language: the former app kept `ptBR` and `zhCN`, which are still in some accounts' preferences. */
export function toLanguage(value: unknown): Language | undefined {
  if (value === 'ptBR') return 'pt-BR';
  if (value === 'zhCN') return 'zh-CN';
  return isLanguage(value) ? value : undefined;
}

/**
 * The supported language closest to what the browser prefers, in its order of preference: an exact tag first
 * (`pt-BR`), then the base language (`de-CH` is German, `zh-TW` is not Simplified Chinese, `pt-PT` is Portuguese).
 */
export function detectLanguage(preferred: readonly string[]): Language {
  for (const raw of preferred) {
    const tag = raw.toLowerCase();
    const exact = LANGUAGES.find((l) => l.code.toLowerCase() === tag);
    if (exact) return exact.code;
    const base = tag.split('-')[0];
    if (base === 'zh') {
      if (tag === 'zh' || /^zh-(cn|sg|hans)/.test(tag)) return 'zh-CN';
      continue;
    }
    if (base === 'pt') return 'pt-BR';
    const loose = LANGUAGES.find((l) => l.code.toLowerCase() === base);
    if (loose) return loose.code;
  }
  return DEFAULT_LANGUAGE;
}
