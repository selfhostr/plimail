import type { Shape } from '../i18n/core.ts';
import type { acc as fr } from './accountStrings.ts';
export const acc: Shape<typeof fr> = {
  section: 'Utenti connessi',
  switchTo: (name: string) => `Passa a ${name}`,
  locked: 'bloccato',
  add: 'Aggiungi un utente',
  full: (max: number) => `Al massimo ${max} utenti su questo browser`,
  continueAs: (name: string) => `Continua come ${name}`,
  signedInHere: 'Già connesso su questo browser',
  failed: 'Il passaggio non è riuscito: la sessione di questo utente potrebbe essere terminata.',
};
