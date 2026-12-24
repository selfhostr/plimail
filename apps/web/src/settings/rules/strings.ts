// The texts of Réglages > Courrier > Règles.
import { defineStrings } from '../../i18n/core.ts';
export const rt = defineStrings('settings.rules.strings.rt', {
  // Règles de Plimail
  rules: 'Règles',
  automatic: 'Tri et réponse automatiques',
  rulesList: 'Règles',
  newRule: 'Nouvelle règle',
  runNow: 'Appliquer maintenant',
  running: 'Lancement…',
  runStarted:
    "C'est lancé. Les règles passent sur les messages de la boîte de réception, cela peut prendre quelques minutes.",
  runUnavailable: "Ce serveur ne peut pas encore appliquer les règles à l'existant.",
  runBusy: 'Les règles sont déjà en cours d’application.',
  runError: "Impossible d'appliquer les règles. Réessayez dans un instant.",
  noRules: "Aucune règle pour l'instant. Une règle range, marque ou transfère le courrier qui arrive.",
  unnamed: 'Règle sans nom',
  allAccounts: 'Tous les comptes',
  custom: "Cette règle utilise des éléments que l'éditeur ne gère pas.",
  stops: 'Arrêter les suivantes',
  enable: (name: string) => `Activer la règle ${name}`,
  up: (name: string) => `Monter la règle ${name}`,
  down: (name: string) => `Descendre la règle ${name}`,
  menu: (name: string) => `Plus d'actions : ${name}`,
  moveError: "Impossible de changer l'ordre. Réessayez dans un instant.",
  toggleError: 'Impossible de changer cette règle. Réessayez dans un instant.',
  deleteTitle: (name: string) => `Supprimer la règle « ${name} » ?`,
  deleteBody: 'Le courrier déjà rangé ne bouge pas. Cette action est définitive.',

  // Le formulaire d'une règle
  createTitle: 'Nouvelle règle',
  editTitle: 'Modifier la règle',
  create: 'Créer',
  name: 'Nom',
  namePlaceholder: 'Newsletters, Factures…',
  account: 'Compte',
  logic: 'Quand',
  logicAll: 'Toutes les conditions',
  logicAny: 'Au moins une condition',
  conditions: 'Conditions',
  addCondition: 'Ajouter une condition',
  removeCondition: (n: number) => `Retirer la condition ${n}`,
  conditionField: (n: number) => `Champ de la condition ${n}`,
  conditionOperator: (n: number) => `Comparaison de la condition ${n}`,
  conditionValue: (n: number) => `Valeur de la condition ${n}`,
  conditionHeader: (n: number) => `En-tête de la condition ${n}`,
  actions: 'Actions',
  addAction: 'Ajouter une action',
  removeAction: (n: number) => `Retirer l'action ${n}`,
  actionType: (n: number) => `Type de l'action ${n}`,
  actionValue: (n: number) => `Valeur de l'action ${n}`,
  folder: 'Dossier',
  pickFolder: 'Choisir un dossier',
  forwardTo: 'Adresse du destinataire',
  stopProcessing: 'Arrêter les règles suivantes quand celle-ci s’applique',
  headerPlaceholder: 'X-Mailer',
  valuePlaceholder: 'Texte',
  noConditions: 'Ajoutez au moins une condition.',
  noActions: 'Ajoutez au moins une action.',
  emptyValue: 'Une condition a une valeur vide.',
  emptyHeader: "Une condition sur un en-tête a besoin du nom de l'en-tête.",
  noFolder: 'Choisissez le dossier où ranger le courrier.',
  badAddress: "L'adresse de transfert n'est pas valide.",
  badRegex: 'Une expression régulière dépasse 200 caractères.',

  fields: {
    from: 'Expéditeur',
    to: 'Destinataire',
    subject: 'Objet',
    body: 'Corps',
    header: 'En-tête',
    has_attachment: 'Pièce jointe',
    read_status: 'État de lecture',
  },
  operators: {
    contains: 'contient',
    not_contains: 'ne contient pas',
    equals: 'est',
    starts_with: 'commence par',
    ends_with: 'finit par',
    regex: 'correspond à (regex)',
  },
  readStates: { read: 'lu', unread: 'non lu' },
  hasAttachment: 'a une pièce jointe',
  actionTypes: {
    move: 'Déplacer vers un dossier',
    archive: 'Archiver',
    delete: 'Mettre à la corbeille',
    forward: 'Transférer à',
    mark_read: 'Marquer comme lu',
    star: 'Suivre',
    set_category: 'Classer dans une catégorie',
    notify: 'Notifier',
  },
  actionShort: {
    move: 'Déplacer',
    archive: 'Archiver',
    delete: 'Corbeille',
    forward: 'Transférer',
    mark_read: 'Marquer lu',
    star: 'Suivre',
    set_category: 'Catégorie',
    notify: 'Notifier',
  },
  categories: {
    primary: 'Principal',
    newsletter: 'Newsletters',
    promotion: 'Promotions',
    automated: 'Automatique',
    social: 'Réseaux sociaux',
  },
  and: ' et ',
  or: ' ou ',

  // Adresses bloquées
  blocked: 'Adresses bloquées',
  blockedList: 'Adresses bloquées',
  block: 'Bloquer une adresse',
  blockTitle: 'Bloquer une adresse',
  blockConfirm: 'Bloquer',
  address: 'Adresse',
  addressPlaceholder: 'quelquun@exemple.ch',
  noBlocked: 'Aucune adresse bloquée.',
  blockedOn: (date: string) => `Bloquée le ${date}`,
  unblock: 'Débloquer',
  unblockLabel: (email: string) => `Débloquer ${email}`,
  unblockTitle: (email: string) => `Débloquer ${email} ?`,
  unblockBody: 'Ses prochains messages arriveront de nouveau dans la boîte de réception.',
  badBlockAddress: 'Saisissez une adresse e-mail complète.',

  // Filtres du serveur
  server: 'Filtres du serveur de mail',
  account2: 'Compte',
  accountPick: 'Compte des filtres du serveur',
  noSieveAccount: 'Aucun de vos comptes ne gère ces filtres.',
  notSupported: 'Non pris en charge',
  reasons: {
    oauth: 'Ce compte se connecte sans mot de passe : son serveur ne le permet pas pour les filtres.',
    unreachable: 'Le serveur de filtres de ce compte ne répond pas.',
    timeout: 'Le serveur de filtres a mis trop de temps à répondre.',
    no_starttls: "Le serveur n'offre pas de connexion chiffrée pour les filtres.",
    tls_failed: 'La connexion chiffrée au serveur de filtres a échoué.',
    no_plain: "Le serveur n'accepte pas la connexion par mot de passe pour les filtres.",
    closed: 'Le serveur a fermé la connexion aux filtres.',
    protocol: 'Le serveur de filtres ne parle pas le protocole attendu.',
  } as Record<string, string>,
  reasonOther: 'Ce serveur ne propose pas de filtres que Plimail puisse gérer.',
  filters: 'Filtres',
  filtersList: 'Filtres du serveur',
  newFilter: 'Nouveau filtre',
  noFilters: 'Aucun filtre sur ce serveur.',
  saveFilters: 'Enregistrer les filtres',
  filterTitleNew: 'Nouveau filtre',
  filterTitleEdit: 'Modifier le filtre',
  filterField: 'Champ',
  filterContains: 'Contient',
  filterAction: 'Action',
  filterFolder: 'Dossier',
  filterAddress: 'Adresse de redirection',
  filterFields: { from: 'Expéditeur', subject: 'Objet', recipient: 'Destinataire' },
  filterActions: {
    move: 'Déplacer',
    markRead: 'Marquer comme lu',
    delete: 'Mettre à la corbeille',
    redirect: 'Rediriger',
  },
  filterSummary: (field: string, contains: string) => `${field} contient « ${contains} »`,
  filterRemoveTitle: 'Retirer ce filtre ?',
  filterRemoveBody: 'Il disparaît de la liste et du serveur au prochain enregistrement des filtres.',
  filterRemove: 'Retirer',
  filterEmpty: 'Le texte à chercher est vide.',
  filterNeedFolder: 'Choisissez un dossier.',
  filterNeedAddress: "Saisissez l'adresse de redirection.",
  saved: 'Enregistré',
  savedWarn: (w: string) => `Enregistré. Le serveur signale : ${w}`,
  fromServer: (n: number) => `Filtres du serveur, ${n}`,

  unmanaged:
    "Le script de ce serveur n'a pas été écrit par Plimail, ou il a été modifié à la main. Plimail ne le réécrit pas : le voici en lecture seule.",
  scriptLabel: 'Script actuel',
  scriptEdit: 'Modifier le script',
  scriptEditor: 'Éditeur de script Sieve',
  scriptCheck: 'Vérifier',
  scriptSave: 'Enregistrer le script',
  scriptClose: 'Fermer',
  scriptOk: 'Le serveur accepte ce script.',
  scriptWarn: (w: string) => `Le serveur accepte ce script, avec un avertissement : ${w}`,
  scriptNoScript: "Il n'y a pas encore de script Plimail sur ce serveur.",
  alsoActiveInfo: (name: string) =>
    `Votre serveur exécute aussi le script « ${name} », que Plimail n'a pas écrit. Il peut ranger, transférer ou supprimer des mails : les filtres ci-dessous ne le montrent pas.`,
  otherScriptShow: 'Voir ce script',
  otherScriptLabel: (name: string) => `Script « ${name} »`,
  otherActiveInfo: (name: string) =>
    `Le script « ${name} » est actif sur ce serveur. À l'enregistrement, Plimail y ajoutera une ligne « include » pour lancer ses filtres. Le reste du script ne change pas.`,

  // Conflits
  includeTitle: 'Ajouter Plimail à votre script actif ?',
  includeBody: (name: string) =>
    `Le script « ${name} » est actif sur ce serveur. Plimail y ajoute une ligne « include » vers son propre script, sans toucher au reste.`,
  includeConfirm: 'Ajouter',
  replaceTitle: 'Remplacer le script actif ?',
  replaceBody: (name: string) =>
    `Le script « ${name} » est actif sur ce serveur, et il ne peut pas inclure celui de Plimail. En le remplaçant, le script de Plimail devient le script actif et « ${name} » cesse de s'exécuter.`,
  replaceConfirm: 'Remplacer',
  storeOnly: 'Enregistrer sans activer',
  editedTitle: 'Écraser le script modifié à la main ?',
  editedBody:
    "Le script de Plimail sur ce serveur a été modifié à la main. L'enregistrer le remplace par celui que Plimail génère.",
  editedConfirm: 'Écraser',
  notPlimailTitle: (name: string) => `Écraser le script « ${name} » ?`,
  notPlimailBody: (name: string) =>
    `Un script nommé « ${name} » existe déjà sur ce serveur et n'a pas été écrit par Plimail. L'enregistrer le remplace.`,

  errors: {
    readOnly:
      'Les filtres du serveur ne peuvent pas être modifiés pour le moment (serveur en lecture seule).',
    authFailed: 'Le serveur a refusé la connexion aux filtres. Vérifiez le mot de passe du compte.',
    upstream: 'Impossible de joindre le serveur de filtres. Réessayez dans un instant.',
    rateLimited: 'Trop de requêtes vers le serveur de mail. Réessayez dans une minute.',
    rejected: (text: string) => `Le serveur a refusé le script : ${text}`,
    invalidRule: (n: number | undefined) =>
      n === undefined ? 'Un filtre est invalide.' : `Le filtre ${n + 1} est invalide.`,
    invalidVacation: "La réponse d'absence est invalide.",
    unknownFolder: "Un des dossiers choisis n'existe pas sur ce compte.",
    extension: 'Ce serveur ne gère pas une des fonctions utilisées (extension Sieve manquante).',
    noTrash: 'Ce compte n’a pas de dossier corbeille pour le filtre « mettre à la corbeille ».',
    generic: "Impossible d'enregistrer. Réessayez dans un instant.",
  },

  // Réponse d'absence
  vacation: "Réponse d'absence",
  vacationMoved: "La réponse d'absence se règle maintenant dans sa propre section, compte par compte.",
  vacationMovedLink: 'Ouvrir le répondeur',
  noVacationNeeded: 'Choisissez un compte compatible plus haut.',
});

/** Texts for the server messages of the rules routes that have none in `rt`. */
export const rse = defineStrings('settings.rules.strings.rse', {
  badRegexPattern: 'Une expression régulière est invalide ou trop complexe.',
  regexLimit: 'Vous avez atteint la limite de 100 expressions régulières dans les règles actives.',
  folderNotFound: "Ce dossier n'existe pas sur ce compte.",
  tooManyConditions: 'Une règle peut avoir 20 conditions au plus.',
  accountNotFound: "Ce compte n'existe plus.",
});

/** The server's English messages of the rules routes, as texts for the form (read on each access, in the language in force). */
export const ruleServerErrors: Record<string, string> = {
  get 'Condition value cannot be empty'() {
    return rt.emptyValue;
  },
  get 'Header name is required for header conditions'() {
    return rt.emptyHeader;
  },
  get 'Forward action requires one valid email address'() {
    return rt.badAddress;
  },
  get 'A regex pattern may have at most 200 characters'() {
    return rt.badRegex;
  },
  get 'Regex pattern is invalid or too complex (possible catastrophic backtracking)'() {
    return rse.badRegexPattern;
  },
  get 'A user may have at most 100 regex conditions across enabled rules'() {
    return rse.regexLimit;
  },
  get 'Move destination folder not found for this account'() {
    return rse.folderNotFound;
  },
  get 'A rule may have at most 20 conditions'() {
    return rse.tooManyConditions;
  },
  get 'Account not found'() {
    return rse.accountNotFound;
  },
};
