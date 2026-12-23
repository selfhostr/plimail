import type { Shape } from '../../i18n/core.ts';
import type { kAgo as frAgo, k as frK } from './strings.ts';
export const k: Shape<typeof frK> = {
  cancel: 'Abbrechen',
  close: 'Schließen',
  info: 'Weitere Informationen',
  save: 'Speichern',
  add: 'Hinzufügen',
  edit: 'Bearbeiten',
  remove: 'Entfernen',
  rename: 'Umbenennen',
  more: (what: string) => `Weitere Aktionen: ${what}`,
  foldShow: (count?: number | null) => (count == null ? 'Anzeigen' : `Anzeigen (${count})`),
  foldShowLabel: (what: string, count?: number | null) =>
    count == null ? `Anzeigen: ${what}` : `Anzeigen: ${what} (${count})`,
  foldHide: 'Ausblenden',
  foldHideLabel: (what: string) => `Ausblenden: ${what}`,
  pending: 'Einen Moment …',
  loading: 'Wird geladen …',
  loadError: 'Dieser Bereich konnte nicht geladen werden. Bitte gleich noch einmal versuchen.',
  saveError: 'Speichern fehlgeschlagen. Bitte gleich noch einmal versuchen.',
  unavailable: 'Auf diesem Server noch nicht verfügbar.',
  adminGroups: { people: 'Personen', services: 'Dienste', maintenance: 'Wartung' },
  servicesWords: 'KI-Assistent, Modell, OpenRouter, Transkription, Giphy GIF, API-Schlüssel',
};

export const kAgo: Shape<typeof frAgo> = {
  now: 'gerade eben',
  minutes: (m: number) => `vor ${m} Min.`,
  hours: (h: number) => `vor ${h} Std.`,
  yesterday: 'gestern',
  days: (d: number) => `vor ${d} Tagen`,
};
