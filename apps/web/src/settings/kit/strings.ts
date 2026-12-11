// Texts shared by the settings sections. Each section keeps its own texts in `<section>/strings.ts`, so
// sections stay in their own files; they move to the app's i18n with the rest of `src/strings.ts`.

import { defineStrings, formatDate } from '../../i18n/core.ts';
import type { PartId, SectionId } from '../sections.tsx';

export const k = defineStrings('settings.kit.strings.k', {
  cancel: 'Annuler',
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
  /** The subtitle under the title of each tab. */
  hints: {
    general: "S'applique à tous vos comptes, sur cet appareil et les autres.",
    accounts: 'Vos boîtes mail, agendas et carnets, leur état de synchronisation, et vos données.',
    mail: 'Règles et filtres, répondeur, signatures, étiquettes et notifications.',
    calendar: "Les agendas affichés, le fuseau horaire, et les carnets d'adresses synchronisés.",
    security: "Mot de passe, double authentification, clés d'accès, jetons et sessions.",
    ai: "Résumer, traduire, rédiger. Rien ne part tant qu'il est désactivé.",
    system: 'La version, les nouveautés et la synchronisation.',
  } satisfies Record<SectionId, string>,
  /** The subtitle under the title of each page a tab stacks. */
  partHints: {
    behaviour: 'Comment le courrier réagit à vos actions.',
    compose: 'La police, la taille et la couleur du texte de chaque nouveau message.',
    shortcuts: 'Les touches des actions de la liste des mails.',
    accounts: 'Vos boîtes mail, agendas CalDAV et carnets CardDAV, et leur état de synchronisation.',
    data: 'Exporter, importer, retirer un compte ou supprimer votre compte Plimail.',
    signatures: 'Une bibliothèque de signatures, puis laquelle va avec chaque compte et chaque identité.',
    labels: 'Des étiquettes libres à poser sur vos mails, gardées sur le serveur IMAP.',
    rules: 'Ce qui arrive au courrier entrant : règles de Plimail et filtres du serveur.',
    autoreply: 'Une réponse automatique pendant votre absence, compte par compte, une fois par expéditeur.',
    notifications: 'Les notifications de ce navigateur, et les comptes qui en envoient.',
    calendar: 'Les agendas affichés, le fuseau horaire et le premier jour de la semaine.',
    contacts: "Les carnets d'adresses synchronisés et ce qu'ils contiennent.",
    about: 'La version, les licences et le code source.',
    'whats-new': 'Les nouveautés des dernières versions.',
    advanced: "La version du serveur, la synchronisation et l'index de recherche.",
  } satisfies Record<PartId, string>,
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
