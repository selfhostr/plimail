// Texts shared by the settings sections. Each section keeps its own texts in `<section>/strings.ts`, so
// sections stay in their own files; they move to the app's i18n with the rest of `src/strings.ts`.

import { defineStrings, formatDate } from '../../i18n/core.ts';

export const k = defineStrings('settings.kit.strings.k', {
  cancel: 'Annuler',
  close: 'Fermer',
  info: 'Plus d’informations',
  save: 'Enregistrer',
  add: 'Ajouter',
  edit: 'Modifier',
  remove: 'Supprimer',
  rename: 'Renommer',
  more: (what: string) => `Plus d'actions : ${what}`,
  foldShow: (count?: number | null) => (count == null ? 'Afficher' : `Afficher (${count})`),
  foldShowLabel: (what: string, count?: number | null) =>
    count == null ? `Afficher : ${what}` : `Afficher : ${what} (${count})`,
  foldHide: 'Masquer',
  foldHideLabel: (what: string) => `Masquer : ${what}`,
  pending: 'Un instant…',
  loading: 'Chargement…',
  loadError: 'Impossible de charger cette section. Réessayez dans un instant.',
  saveError: "Impossible d'enregistrer. Réessayez dans un instant.",
  unavailable: 'Pas encore disponible sur ce serveur.',
  /** The groups of the administration's pages in the navigation. */
  adminGroups: { people: 'Personnes', services: 'Services', maintenance: 'Maintenance' },
  /** What « Services et clés » holds, so that the search of the settings finds it by those names. */
  servicesWords: 'Assistant IA, modèle, OpenRouter, transcription, GIF Giphy, clé API',
});

export const kAgo = defineStrings('settings.kit.strings.kAgo', {
  now: "à l'instant",
  minutes: (m: number) => `il y a ${m} min`,
  hours: (h: number) => `il y a ${h} h`,
  yesterday: 'hier',
  days: (d: number) => `il y a ${d} jours`,
});

/** « il y a 3 min », « hier », « 12 mars » : when something last happened, from an ISO time. */
export function ago(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 45) return kAgo.now;
  const m = Math.round(s / 60);
  if (m < 60) return kAgo.minutes(m);
  const h = Math.round(m / 60);
  if (h < 24) return kAgo.hours(h);
  const d = Math.round(h / 24);
  if (d === 1) return kAgo.yesterday;
  if (d < 7) return kAgo.days(d);
  return formatDate(then, { day: 'numeric', month: 'long', year: 'numeric' });
}
