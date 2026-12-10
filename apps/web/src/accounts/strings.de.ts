import type { Shape } from '../i18n/core.ts';
import type { m as fr } from './strings.ts';
export const m: Shape<typeof fr> = {
  dot: (name: string) => `Konto ${name}`,
  filter: {
    label: 'Nach Konto filtern',
    all: 'Alle',
    unreadStale: 'letzte Abfrage, nicht aktuell',
  },
  unread: (n: number) => `${n} ungelesen`,
  unreadUnknown: 'Anzahl ungelesener Nachrichten derzeit unbekannt',
  reorder: {
    handle: (name: string) => `Konto ${name} verschieben`,
    hint: 'Zum Umsortieren ziehen oder Alt + Pfeil nach oben oder unten.',
    moved: (name: string, pos: number, total: number) =>
      `${name} auf Position ${pos} von ${total} verschoben`,
    error: 'Die Reihenfolge der Konten konnte nicht gespeichert werden.',
  },
  goTo: (name: string) => `Zu Konto ${name} wechseln`,
  goToKeywords: 'konto postfach mail wechseln ändern',
  help: { goTo: 'Zu Konto 1 bis 9 wechseln', keys: ['g', '1…9'] },
  color: {
    label: 'Farbe',
    option: (c: string) => `Farbe ${c}`,
    names: {
      '#4f8cff': 'Blau',
      '#e0634b': 'Rot',
      '#2fa66a': 'Grün',
      '#b06be0': 'Violett',
      '#e0a93a': 'Bernstein',
      '#1fa8b8': 'Türkis',
      '#d8568f': 'Rosa',
      '#8a919c': 'Grau',
    },
  },
  receivedOn: (name: string) => `Empfangen auf ${name}`,
};
