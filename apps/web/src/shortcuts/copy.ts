// How the registry's key tokens read on a keyboard that is not a Mac's. The tokens themselves (`Entrée`, `Maj`…)
// stay what the registry and the custom bindings compare; only what is shown changes with the language.
import { defineStrings } from '../i18n/core.ts';

export const kn = defineStrings('shortcuts.copy.kn', {
  Entrée: 'Entrée',
  Échap: 'Échap',
  Maj: 'Maj',
  Suppr: 'Suppr',
});

export function keyName(key: string): string {
  return key in kn ? ((kn as Record<string, string>)[key] ?? key) : key;
}
