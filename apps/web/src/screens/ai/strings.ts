// French copy of the assistant. It joins `src/strings.ts` when `packages/i18n` takes them all.
import { defineStrings } from '../../i18n/core.ts';

export const ta = defineStrings('screens.ai.strings.ta', {
  assistant: 'Assistant IA',
  askLabel: "Demander à l'IA",
  askPlaceholder: 'Demander quelque chose sur ce mail…',
  draftLabel: 'Rédiger à partir de quelques mots',
  draftPlaceholder: 'Quelques mots sur ce que vous voulez écrire…',
  assistantItem: { label: "Demander à l'assistant", hint: 'Une conversation à côté du brouillon' },
  search: {
    button: "Chercher avec l'IA",
    title: 'Chercher dans mes mails',
    intro:
      "Décrivez avec vos mots le mail que vous cherchez : l'IA lance des recherches dans votre boîte et vous liste ce qu'elle trouve.",
    notice: (provider: string) =>
      `La recherche IA envoie votre demande, les en-têtes et de courts extraits des mails trouvés à ${provider}. Si les extraits ne suffisent pas, elle peut aussi lire le texte de 3 mails au plus.`,
    noticeLocal: (provider: string) =>
      `La recherche IA envoie votre demande, les en-têtes et de courts extraits des mails trouvés au modèle de ce serveur (${provider}) : rien ne quitte le serveur.`,
    placeholder: 'Ex. : la facture Swisscom de novembre',
    suggestions: [
      'La facture Swisscom de novembre',
      'Les mails de Marc sur le devis',
      'Mes billets de train',
    ],
    searching: 'Recherche dans vos mails…',
    searched: (query: string) => `Recherche : ${query}`,
    searchesLabel: 'Recherches lancées',
    foundLabel: (n: number) => (n === 1 ? '1 mail trouvé' : `${n} mails trouvés`),
    none: 'Aucun mail trouvé.',
    noSender: '(expéditeur inconnu)',
    attachment: ', avec pièce jointe',
  },
  read: {
    summarize: { label: 'Résumer', hint: 'Les points clés du fil en 3 lignes' },
    reply: { label: 'Rédiger une réponse', hint: 'Un brouillon à relire avant envoi' },
    translate: { label: 'Traduire', hint: 'Dans la langue de votre choix' },
    tasks: { label: 'Extraire les tâches', hint: 'Dates, demandes, rendez-vous' },
    event: { label: 'Ajouter à l’agenda', hint: 'Si le mail parle d’un rendez-vous' },
  },
  write: {
    improve: { label: 'Améliorer', hint: 'Plus clair, sans changer le sens' },
    shorten: { label: 'Raccourcir', hint: "L'essentiel, en moins de mots" },
    fix: { label: 'Corriger', hint: 'Orthographe et grammaire' },
  },
  chat: {
    inputLabel: 'Votre demande à l’assistant',
    send: 'Envoyer',
    stop: 'Arrêter',
    you: 'Vous',
    ai: 'Assistant',
    replace: 'Remplacer le brouillon',
    insert: 'Insérer',
    copy: 'Copier',
    copied: 'Copié',
    replaced: 'Brouillon remplacé.',
    inserted: 'Texte inséré dans le brouillon.',
    thinking: 'L’assistant écrit…',
    log: 'Conversation avec l’assistant',
    reset: 'Nouvelle conversation',
    history: {
      title: 'Conversations',
      empty: 'Aucune conversation.',
      delete: 'Supprimer',
      deleteOne: 'Supprimer la conversation',
      deleteAll: 'Tout supprimer',
      back: 'Retour',
      deleted: 'Conversation supprimée.',
      allDeleted: 'Toutes les conversations sont supprimées.',
      cancel: 'Annuler',
      confirmOne: 'Supprimer cette conversation ?',
      confirmAll: 'Supprimer toutes les conversations ? Cette action est définitive.',
      confirm: 'Supprimer',
      failed: 'Impossible de charger les conversations.',
    },
  },
  /** The Assistant of Courrier, beside the reading pane, open from any screen. */
  dock: {
    title: 'Assistant',
    composeAbout: (subject: string) => `Brouillon « ${subject} »`,
    placeholder: 'Demander à l’assistant',
    answer: 'Répondre',
    reply: 'Répondre avec ce texte',
    replied: 'Réponse ouverte dans Écrire.',
    newMail: 'Nouveau mail avec ce texte',
    newMailDone: 'Nouveau mail ouvert dans Écrire.',
    noSubject: '(sans objet)',
  },
  /** The mail or event a question is about, and what the assistant went to read by itself. */
  about: {
    context: 'Envoyé avec votre demande',
    remove: (name: string) => `Retirer « ${name} »`,
    withEarlier: 'avec les mails précédents',
    untitled: '(sans titre)',
    answered: 'Mail auquel vous répondez',
    reads: 'Consulté par l’assistant',
    read: (name: string) => `Lu : ${name}`,
    calendar: (days: string) => `Agenda, ${days}`,
    searchedCalendar: (words: string) => `Recherche dans l’agenda : ${words}`,
    searchingCalendar: 'Recherche dans l’agenda…',
    readingFile: 'Lecture du fichier…',
    unread: 'Mails non lus',
    waiting: 'Mails sans réponse',
    contacts: (words: string) => `Contacts : ${words}`,
    searchingContacts: 'Recherche dans les contacts…',
    readingInbox: 'Lecture de la boîte de réception…',
    model: (name: string) => `Répondu par ${name}`,
  },
  /** The files given to the assistant, above the field. */
  files: {
    label: 'Fichiers envoyés avec votre demande',
    add: 'Ajouter un fichier',
    drop: 'Déposer le fichier ici',
    tooMany: (n: number) => `${n} fichiers au plus.`,
    reading: 'Lecture…',
    pages: (n: number) => (n === 1 ? '1 page' : `${n} pages`),
    truncated: 'seul le début est lu',
    attach: (name: string) => `Joindre « ${name} » au mail`,
    failed: {
      too_large: 'Trop lourd : 25 Mo au plus',
      full: 'Trop de fichiers en attente',
      failed: 'Échec de l’envoi',
    },
    problems: {
      unsupported: 'Illisible : ce type de fichier n’est pas pris en charge',
      protected: 'Illisible : protégé par un mot de passe',
      no_text: 'Illisible : aucun texte, sans doute un scan',
      broken: 'Illisible : fichier abîmé',
      too_large: 'Illisible : fichier trop volumineux',
      busy: 'Illisible pour le moment : réessayez',
      no_images: 'Le modèle utilisé ne lit pas les images',
    },
  },
  /** The empty conversation: a title for what is in context, and what to ask of it. */
  start: {
    titles: {
      mail: 'Que faire de ce mail ?',
      event: 'Que faire de cet événement ?',
      draft: 'Que faire de ce brouillon ?',
      nothing: 'Que puis-je faire pour vous ?',
    },
    summarize: { label: 'Résumer', ask: 'Résume ce mail' },
    reply: { label: 'Écrire une réponse', ask: 'Écris une réponse à ce mail' },
    tasks: { label: 'Trouver les tâches', ask: 'Trouve les tâches dans ce mail' },
    event: { label: 'Ajouter à l’agenda', ask: 'Ajoute à l’agenda le rendez-vous de ce mail' },
    translate: { label: 'Traduire', ask: (language: string) => `Traduis ce mail en ${language}` },
    prepare: { label: 'Préparer ce rendez-vous', ask: 'Aide-moi à préparer ce rendez-vous' },
    related: { label: 'Trouver les mails liés', ask: 'Trouve les mails liés à ce rendez-vous' },
    guests: {
      label: 'Écrire aux invités',
      ask: 'Écris un message aux invités pour confirmer ce rendez-vous',
    },
    fix: { label: 'Corriger', ask: 'Corrige les fautes' },
    shorten: { label: 'Raccourcir', ask: 'Raccourcis le texte' },
    tone: { label: 'Ton plus professionnel', ask: 'Rends le ton plus professionnel' },
    waiting: { label: 'Quels mails attendent une réponse ?', ask: 'Quels mails attendent une réponse ?' },
    unread: { label: 'Résumer mes mails non lus', ask: 'Résume mes mails non lus' },
    week: { label: 'Que contient ma semaine ?', ask: 'Que contient ma semaine ?' },
    write: { label: 'Écrire un mail', ask: 'Écris un mail à ' },
  },
  /** What leaves the server, said where the user acts. */
  sendsTo: (provider: string) => `Le texte part chez ${provider}.`,
  sendsToLocal: (provider: string) => `Le texte reste sur ce serveur (${provider}).`,
  disabled: "L'assistant IA est désactivé : rien n'est envoyé.",
  enableIn: 'Activer dans les réglages',
  openSettings: "Ouvrir les réglages de l'assistant",
  unavailable: "L'assistant IA est désactivé par l'administrateur.",
  settingsError: "Impossible de savoir si l'assistant est actif.",
  panel: {
    ask: 'Réponse',
    summarize: 'Résumé',
    reply: 'Brouillon de réponse',
    translate: (language: string) => `Traduction en ${language}`,
    tasks: 'Tâches proposées',
    event: 'Événement proposé',
    improve: 'Texte amélioré',
    shorten: 'Texte raccourci',
    fix: 'Texte corrigé',
    draft: 'Brouillon',
    writing: "L'IA écrit…",
    close: 'Fermer',
    stop: 'Arrêter',
    copy: 'Copier',
    copied: 'Copié',
    retry: 'Réessayer',
    replace: 'Remplacer le texte',
    insert: 'Insérer',
    discard: 'Ignorer',
    openCompose: 'Ouvrir dans Écrire',
    language: 'Langue',
    disclaimer: "Écrit par l'IA : relisez avant de vous en servir.",
  },
  tasks: {
    none: "L'IA n'a trouvé aucune tâche dans ce mail.",
    list: 'Liste',
    noList: 'Aucune liste de tâches modifiable.',
    due: (when: string) => `Échéance ${when}`,
    create: (n: number) => (n === 1 ? 'Créer 1 tâche' : `Créer ${n} tâches`),
    created: (n: number) => (n === 1 ? '1 tâche créée.' : `${n} tâches créées.`),
    failed: (n: number) =>
      n === 1 ? '1 tâche n’a pas pu être créée.' : `${n} tâches n’ont pas pu être créées.`,
  },
  event: {
    overlaps: 'En même temps :',
    none: "L'IA n'a trouvé aucun rendez-vous dans ce mail.",
    title: 'Titre',
    start: 'Début',
    end: 'Fin',
    allDay: 'Toute la journée',
    location: 'Lieu',
    calendar: 'Agenda',
    noCalendar: 'Aucun agenda modifiable.',
    add: "Ajouter à l'agenda",
    added: "Ajouté à l'agenda.",
    failed: "L'événement n'a pas pu être ajouté.",
  },
  errors: {
    ai_disabled: "L'assistant IA est désactivé : rien n'a été envoyé.",
    ai_not_configured:
      "L'assistant IA n'est pas configuré : choisissez un fournisseur et sa clé dans les réglages.",
    ai_quota: 'Quota atteint.',
    /** `left` is the countdown, `1:30`. */
    ai_quota_in: (left: string) => `Réessayez dans ${left}.`,
    ai_quota_ready: 'Quota rétabli : vous pouvez réessayer.',
    ai_unreachable: 'Le fournisseur est injoignable. Réessayez dans un moment.',
    ai_provider_error: 'Le fournisseur a refusé la demande. Vérifiez la clé et le modèle dans les réglages.',
    file_gone: 'Un fichier n’est plus disponible : ajoutez-le de nouveau.',
    network: 'Pas de connexion au serveur.',
    unknown: "L'assistant n'a pas pu répondre.",
  },
  settings: {
    hint: "Résumer, traduire, rédiger. Rien ne part tant qu'il est désactivé.",
    enable: "Activer l'assistant IA",
    enableHint:
      'Quand il est actif, ce qu’il lit pour vous répondre (mails, brouillon, agenda, contacts, fichiers, votre nom et vos dossiers) est envoyé au fournisseur choisi. Jamais automatiquement.',
    provider: 'Fournisseur',
    providerLocal: 'sur ce serveur',
    model: 'Modèle',
    modelHint: (defaultModel: string | null) =>
      defaultModel
        ? `Modèle par défaut : ${defaultModel}. Remplacez-le pour en utiliser un autre.`
        : "Obligatoire : ce fournisseur n'a pas de modèle par défaut.",
    baseUrl: 'Adresse du serveur',
    baseUrlHint:
      "En https, sur une adresse publique. Pour un service privé (un Ollama voisin), l'administrateur le déclare dans la configuration.",
    providerKeyWarning:
      "Changer de fournisseur ou d'adresse efface la clé enregistrée : il faudra en saisir une nouvelle.",
    modelRequired: 'Nom du modèle',
    keyCleared: 'La clé enregistrée a été effacée. Saisissez celle de ce fournisseur.',
    key: 'Clé API',
    keyHint: "Enregistrée sur le serveur et chiffrée. Elle n'est jamais réaffichée.",
    keyStored: 'Une clé est enregistrée.',
    keyNone: 'Aucune clé enregistrée.',
    keyPlaceholder: 'Collez la clé ici',
    keySave: 'Enregistrer la clé',
    keyReplace: 'Remplacer',
    keyDelete: 'Supprimer la clé',
    translateTo: 'Traduire vers',
    saved: 'Enregistré.',
    saveError: "L'enregistrement a échoué.",
    loadError: 'Impossible de charger les réglages de l’assistant.',
    sections: { assistant: 'Assistant', provider: 'Fournisseur', translation: 'Traduction' },
    adminOff: "Désactivé par l'administrateur",
    adminOffHint:
      "L'assistant IA n'est pas proposé à ce compte. Rien n'est envoyé à un fournisseur ; l'administrateur du serveur peut le réactiver.",
    chooseProvider: 'Choisir…',
    instanceOption: (label: string) => `Compte de l'instance, ${label}`,
    instanceModel: "Choisi par l'administrateur pour tous les comptes de l'instance.",
    instanceOnly:
      "L'administrateur fait utiliser le compte de l'instance : vous ne pouvez pas brancher le vôtre.",
    instanceHint:
      "Le compte de l'instance est celui que l'administrateur a configuré pour tout le monde. Choisissez un fournisseur pour utiliser votre propre compte, avec votre clé et votre modèle.",
  },
} as const);

export const languageNames = defineStrings('screens.ai.strings.languageNames', {
  fr: 'français',
  en: 'anglais',
  de: 'allemand',
  it: 'italien',
  es: 'espagnol',
  pt: 'portugais',
  nl: 'néerlandais',
});

/** The languages offered for translation, by BCP 47 tag. `label` is read when used, in the language in force. */
export const languages: readonly { tag: string; label: string }[] = (
  ['fr', 'en', 'de', 'it', 'es', 'pt', 'nl'] as const
).map((tag) => ({
  tag,
  get label() {
    return languageNames[tag];
  },
}));

export function languageLabel(tag: string): string {
  return languages.find((l) => l.tag === tag)?.label ?? tag;
}
