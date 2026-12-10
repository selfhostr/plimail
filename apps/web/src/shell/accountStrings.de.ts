import type { Shape } from '../i18n/core.ts';
import type { acc as fr } from './accountStrings.ts';
export const acc: Shape<typeof fr> = {
  section: 'Angemeldete Benutzer',
  switchTo: (name: string) => `Zu ${name} wechseln`,
  locked: 'gesperrt',
  add: 'Benutzer hinzufügen',
  full: (max: number) => `Höchstens ${max} Benutzer in diesem Browser`,
  continueAs: (name: string) => `Weiter als ${name}`,
  signedInHere: 'In diesem Browser bereits angemeldet',
  failed: 'Der Wechsel ist fehlgeschlagen: Die Sitzung dieses Benutzers ist möglicherweise abgelaufen.',
};
