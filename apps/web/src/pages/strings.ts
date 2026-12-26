// French copy of the extra pages: errors, 404, help, about, what's new, tab titles.
import { defineStrings } from '../i18n/core.ts';
export const p = defineStrings('pages.strings.p', {
  appName: 'Plimail',
  backToMail: 'Retour au courrier',
  reload: 'Recharger',
  /** What a sign-out may say: in the first load, since it must not wait for anything (app/surely.tsx). */
  signOut: {
    waiting: {
      title: 'Déconnexion en attente',
      body: "Le serveur n'a pas répondu : votre session y est encore ouverte. Elle sera fermée dès que le réseau revient. Gardez cette page ouverte jusque-là, surtout si l'ordinateur n'est pas le vôtre.",
    },
    lost: {
      title: "Un message n'est pas enregistré",
      body: "Le serveur ne l'a pas encore reçu. Si vous vous déconnectez maintenant, il est perdu.",
      go: 'Se déconnecter quand même',
    },
  },
  notFound: {
    title: 'Page introuvable',
    description: "Cette adresse ne mène à rien. La page a pu être déplacée, ou l'adresse est mal écrite.",
  },
  error: {
    title: "Quelque chose s'est mal passé",
    description:
      'Plimail a rencontré une erreur inattendue. Vos mails ne sont pas touchés. Rechargez la page, ou retournez au courrier.',
    details: 'Détails techniques',
    id: "Identifiant de l'erreur",
    kind: "Type d'erreur",
    where: 'Écran',
    version: 'Version',
    noPrivate:
      "Ni le contenu de vos mails, ni votre adresse, ni le texte du message d'erreur ne figurent dans ce rapport.",
    copy: 'Copier le rapport',
    copied: 'Rapport copié.',
    copyFailed: 'Impossible de copier : sélectionnez le texte du rapport à la main.',
    reportLabel: 'Rapport',
  },
  help: {
    title: 'Aide',
    sub: 'Raccourcis, recherche et réponses courtes.',
    shortcuts: 'Raccourcis clavier',
    search: 'Opérateurs de recherche',
    searchHint:
      'Tapez-les dans le champ de recherche. Mettez un tiret devant pour exclure (-from:newsletter) et des guillemets pour une phrase (from:"Jean Dupont").',
    operators: [
      { op: 'from:', text: 'Expéditeur : nom ou adresse contient' },
      { op: 'to:', text: 'Destinataire (À ou Cc) : nom ou adresse contient' },
      { op: 'subject:', text: 'Le sujet contient' },
      { op: 'has:attachment', text: 'Avec une pièce jointe' },
      { op: 'is:unread', text: 'Non lus (is:read pour les lus, is:starred pour les suivis)' },
      { op: 'after:', text: 'Reçus à partir de cette date, par exemple after:2026-11-01' },
      { op: 'before:', text: 'Reçus avant cette date' },
      { op: 'in:', text: 'Dans ce dossier (in:all pour tous les dossiers)' },
    ],
    faq: 'Questions fréquentes',
    docs: 'Documentation',
    docsHint: 'Le guide complet, les notes de version et le suivi des problèmes sont sur GitHub.',
    docsLink: 'Ouvrir la documentation',
    questions: [
      {
        q: 'Comment ajouter un compte ?',
        a: 'Ouvrez Réglages, puis Comptes, puis Ajouter un compte. Donnez votre adresse : Plimail devine le serveur, et vous demande seulement le mot de passe quand il ne le trouve pas.',
      },
      {
        q: "Qu'est-ce qu'un mot de passe d'application ?",
        a: "Gmail, iCloud, Outlook et d'autres refusent votre mot de passe habituel pour les logiciels de messagerie. Dans les réglages de sécurité de votre fournisseur, créez un mot de passe d'application (souvent après avoir activé la double authentification), et collez-le dans Plimail à la place.",
      },
      {
        q: 'Pourquoi les images sont-elles bloquées ?',
        a: "Une image distante peut dire à l'expéditeur que vous avez ouvert le mail, et d'où. Plimail les bloque par défaut. Le bandeau au-dessus du mail permet de les afficher une fois, ou toujours pour cet expéditeur.",
      },
      {
        q: "Comment fonctionne l'envoi programmé ?",
        a: "Dans l'écran Écrire, choisissez une date et une heure à côté du bouton Envoyer. Le mail part du serveur à l'heure dite, même si Plimail est fermé. Vous le retrouvez, et vous pouvez l'annuler, dans le dossier Programmés tant qu'il n'est pas parti.",
      },
      {
        q: "Que fait l'IA de mes données ?",
        a: "Rien tant que vous n’avez pas activé l'assistant dans Réglages, puis Assistant IA. Une fois actif, le texte du mail ouvert (ou du brouillon) n'est envoyé au modèle que quand vous lancez une action, et seulement au fournisseur que vous avez choisi. Aucun mail n'est envoyé en arrière-plan.",
      },
    ],
  },
  about: {
    title: 'À propos',
    sub: 'Plimail, un webmail unifié que vous hébergez vous-même.',
    versions: 'Versions',
    web: 'Application web',
    server: 'Serveur',
    serverSha: 'Révision',
    serverError: 'Indisponible',
    loading: 'Chargement…',
    license: 'Licence',
    licenseText:
      "Plimail est publié sous licence MIT : libre d'usage, de copie et de modification, sans édition payante.",
    credits: 'Crédits',
    creditsText:
      "Écrit par @laupernoe et @Theroxat, avec l'aide de Claude. Construit avec React, TanStack, React Aria, Hono, PostgreSQL et la police Inter.",
    source: 'Code source',
    sourceLink: 'github.com/selfhostr/plimail',
    news: 'Quoi de neuf',
    newsOpen: 'Voir les nouveautés',
  },
  news: {
    title: 'Quoi de neuf',
    intro: (v: string) => `Plimail est passé à la version ${v}.`,
    close: 'Compris',
    closeLabel: 'Fermer',
  },
  menu: {
    label: 'Menu du profil',
    settings: 'Réglages',
    help: 'Aide',
    about: 'À propos',
    news: 'Quoi de neuf',
    account: 'Compte',
    logout: 'Se déconnecter',
  },
  titles: { notFound: 'Page introuvable', error: 'Erreur' },
});
export const DOCS_URL = 'https://github.com/selfhostr/plimail#readme';
export const SOURCE_URL = 'https://github.com/selfhostr/plimail';
