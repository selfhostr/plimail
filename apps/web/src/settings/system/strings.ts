// Texts of Réglages > Système: the administration link, À propos and Quoi de neuf.
export const y = {
  adminTitle: 'Administration du serveur',
  adminHint: 'Utilisateurs, invitations, santé du serveur et journal d’audit. Réservé aux administrateurs.',
  adminOpen: 'Ouvrir',
  adminOpenLabel: "Ouvrir l'administration",
  versions: 'Versions',
  web: 'Application web',
  webHint: 'Ce que ton navigateur a chargé.',
  server: 'Serveur',
  serverHint: 'La version qui tourne sur ton instance.',
  revision: 'Révision',
  loading: 'Chargement…',
  unavailable: 'Indisponible',
  links: 'Liens',
  source: 'Code source',
  sourceHint: 'Le dépôt, les versions publiées et le suivi des problèmes.',
  docs: 'Documentation',
  docsHint: 'Installation, configuration et réponses aux questions fréquentes.',
  issues: 'Signaler un problème',
  issuesHint: 'Ouvre un ticket sur GitHub.',
  open: 'Ouvrir',
  licenses: 'Licences',
  ownLicense: 'Plimail',
  ownLicenseText:
    "Publié sous licence MIT : libre d'usage, de copie et de modification, sans édition payante.",
  thirdParty: 'Bibliothèques et ressources utilisées',
  credits: "Écrit par @laupernoe et @Theroxat, avec l'aide de Claude.",
  newsIntro: (v: string) => `Version ${v} de l'application web.`,
  newsEmpty: 'Aucune nouveauté à afficher.',
};

/** What Plimail is built with, and under which licence each piece is distributed. */
export const thirdParty: { name: string; license: string; url: string }[] = [
  { name: 'React', license: 'MIT', url: 'https://react.dev' },
  { name: 'TanStack Router et Query', license: 'MIT', url: 'https://tanstack.com' },
  {
    name: 'React Aria Components',
    license: 'Apache-2.0',
    url: 'https://react-spectrum.adobe.com/react-aria/',
  },
  { name: 'TipTap', license: 'MIT', url: 'https://tiptap.dev' },
  { name: 'Zustand', license: 'MIT', url: 'https://github.com/pmndrs/zustand' },
  { name: 'Zod', license: 'MIT', url: 'https://zod.dev' },
  { name: 'Hono', license: 'MIT', url: 'https://hono.dev' },
  { name: 'PostgreSQL', license: 'PostgreSQL License', url: 'https://www.postgresql.org' },
  { name: 'Inter (police)', license: 'SIL OFL 1.1', url: 'https://rsms.me/inter/' },
];
