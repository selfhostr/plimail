// Texts shared by the settings sections. Each section keeps its own texts in `<section>/strings.ts`, so
// sections stay in their own files; they move to the app's i18n with the rest of `src/strings.ts`.
import type { PartId, SectionId } from '../sections.tsx';

export const k = {
  cancel: 'Annuler',
  info: 'Plus d’informations',
  save: 'Enregistrer',
  add: 'Ajouter',
  edit: 'Modifier',
  remove: 'Supprimer',
  rename: 'Renommer',
  more: (what: string) => `Plus d'actions : ${what}`,
  pending: 'Un instant…',
  loading: 'Chargement…',
  loadError: 'Impossible de charger cette section. Réessayez dans un instant.',
  saveError: "Impossible d'enregistrer. Réessayez dans un instant.",
  unavailable: 'Pas encore disponible sur ce serveur.',
  /** The subtitle under the title of each tab. */
  hints: {
    general: "S'applique à tous vos comptes, sur cet appareil et les autres.",
    accounts: 'Vos boîtes mail, agendas et carnets, leur état de synchronisation, et vos données.',
    mail: 'Règles et filtres, répondeur, signatures et notifications.',
    calendar: "Les agendas affichés, le fuseau horaire, et les carnets d'adresses synchronisés.",
    security: "Mot de passe, double authentification, clés d'accès, jetons et sessions.",
    ai: "Résumer, traduire, rédiger. Rien ne part tant qu'il est désactivé.",
    system: "L'administration du serveur, la version, les nouveautés et la synchronisation.",
  } satisfies Record<SectionId, string>,
  /** The subtitle under the title of each page a tab stacks. */
  partHints: {
    behaviour: 'Comment le courrier réagit à vos actions.',
    shortcuts: 'Les touches des actions de la liste des mails.',
    accounts: 'Vos boîtes mail, agendas CalDAV et carnets CardDAV, et leur état de synchronisation.',
    data: 'Exporter, importer, retirer un compte ou supprimer votre compte Plimail.',
    signatures: 'Une bibliothèque de signatures, puis laquelle va avec chaque compte et chaque identité.',
    rules: 'Ce qui arrive au courrier entrant : règles de Plimail et filtres du serveur.',
    junk: 'Le courrier indésirable rangé automatiquement, et ce que le filtre a appris de vos choix.',
    autoreply: 'Une réponse automatique pendant votre absence, compte par compte, une fois par expéditeur.',
    notifications: 'Les notifications de ce navigateur, et les comptes qui en envoient.',
    calendar: 'Les agendas affichés, le fuseau horaire et le premier jour de la semaine.',
    contacts: "Les carnets d'adresses synchronisés et ce qu'ils contiennent.",
    admin: 'Utilisateurs, inscriptions, santé du serveur et journal.',
    about: 'La version, les licences et le code source.',
    'whats-new': 'Les nouveautés des dernières versions.',
    advanced: "La version du serveur, la synchronisation et l'index de recherche.",
  } satisfies Record<PartId, string>,
};

/** « il y a 3 min », « hier », « 12 mars » : when something last happened, from an ISO time. */
export function ago(iso: string | null | undefined, now = Date.now()): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const s = Math.max(0, Math.round((now - then) / 1000));
  if (s < 45) return "à l'instant";
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.round(h / 24);
  if (d === 1) return 'hier';
  if (d < 7) return `il y a ${d} jours`;
  return new Date(then).toLocaleDateString('fr-CH', { day: 'numeric', month: 'long', year: 'numeric' });
}
