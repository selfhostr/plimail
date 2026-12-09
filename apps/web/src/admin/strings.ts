// Texts of the instance administration. They move to the app's i18n with the rest of `src/strings.ts`.

import { type AdminSectionId, adminTitle } from './sections.ts';

export { type AdminSectionId, adminSectionIds, isAdminSectionId } from './sections.ts';

export const ad = {
  title: adminTitle,
  nav: "Sections de l'administration",
  back: 'Retour : Administration',
  sections: {
    users: 'Utilisateurs',
    signup: 'Inscriptions',
    email: 'E-mail système',
    ai: 'Assistant IA',
    health: 'Santé',
    audit: "Journal d'audit",
  } satisfies Record<AdminSectionId, string>,
  hints: {
    users: 'Les comptes de cette instance : rôles, double authentification, sessions et suppression.',
    signup: 'Qui peut créer un compte, et les invitations envoyées.',
    ai: "Les fournisseurs que l'instance autorise pour l'assistant, et leur modèle par défaut.",
    email:
      "Le compte SMTP par lequel l'instance envoie ses propres mails : invitations et réinitialisations.",
    health:
      "L'état de chaque service et des comptes mail. Un compte en échec s'affiche ici, jamais en silence.",
    audit: 'Les connexions et les actions des administrateurs, les plus récentes en premier.',
  } satisfies Record<AdminSectionId, string>,

  denied: {
    title: 'Accès réservé',
    body: "Cette page est réservée aux administrateurs de l'instance. Demandez à un administrateur si vous avez besoin d'y accéder.",
    back: 'Retour au courrier',
  },

  users: {
    list: 'Utilisateurs',
    search: 'Rechercher un utilisateur',
    searchPlaceholder: 'Nom ou adresse de récupération',
    create: 'Créer un utilisateur',
    invite: 'Inviter',
    count: (shown: number, total: number) =>
      shown === total ? `${total} utilisateur${total > 1 ? 's' : ''}` : `${shown} sur ${total}`,
    more: 'Afficher plus',
    none: 'Aucun utilisateur ne correspond à cette recherche.',
    you: 'vous',
    admin: 'Administrateur',
    disabled: 'Désactivé',
    active: 'Actif',
    totp: '2FA',
    noTotp: 'Sans 2FA',
    lastSeen: (when: string | null) => (when ? `Vu ${when}` : 'Jamais connecté'),
    created: (when: string) => `Créé le ${when}`,
    actions: (name: string) => `Actions pour ${name}`,
    makeAdmin: 'Rendre administrateur',
    removeAdmin: 'Retirer le rôle administrateur',
    disable: 'Désactiver',
    enable: 'Réactiver',
    resetTotp: 'Réinitialiser la 2FA',
    setPassword: 'Définir un mot de passe',
    logout: 'Forcer la déconnexion',
    remove: 'Supprimer',
  },

  createDialog: {
    title: 'Créer un utilisateur',
    intro:
      'Le compte peut se connecter tout de suite avec ce mot de passe. Il pourra le changer dans ses réglages.',
    username: "Nom d'utilisateur",
    password: 'Mot de passe',
    passwordHint: '8 caractères au moins',
    admin: 'Administrateur',
    submit: 'Créer',
    done: (name: string) => `${name} est créé.`,
  },

  passwordDialog: {
    title: (name: string) => `Mot de passe de ${name}`,
    intro: 'Ses sessions sont fermées, ses appareils de confiance et ses jetons sont oubliés.',
    password: 'Nouveau mot de passe',
    submit: 'Définir',
    done: (name: string) => `Mot de passe de ${name} défini.`,
  },

  confirm: {
    adminOn: (name: string) => ({
      title: `Rendre ${name} administrateur ?`,
      body: "Un administrateur gère tous les comptes de l'instance, les inscriptions et peut supprimer des utilisateurs.",
      action: 'Rendre administrateur',
    }),
    adminOff: (name: string) => ({
      title: `Retirer le rôle administrateur à ${name} ?`,
      body: "Il perd l'accès à cette page tout de suite.",
      action: 'Retirer le rôle',
    }),
    disable: (name: string) => ({
      title: `Désactiver ${name} ?`,
      body: "Ses sessions sont fermées, il ne peut plus se connecter et ses comptes mail ne sont plus synchronisés. Rien n'est supprimé : vous pouvez le réactiver.",
      action: 'Désactiver',
    }),
    totp: (name: string) => ({
      title: `Réinitialiser la 2FA de ${name} ?`,
      body: "Sa double authentification et ses jetons d'API sont supprimés. Il pourra se connecter avec son seul mot de passe puis réactiver la 2FA.",
      action: 'Réinitialiser',
    }),
    logout: (name: string) => ({
      title: `Déconnecter ${name} ?`,
      body: 'Toutes ses sessions sont fermées, sur tous ses appareils. Il devra se reconnecter.',
      action: 'Déconnecter',
    }),
    remove: (name: string) => ({
      title: `Supprimer ${name} ?`,
      body: "Le compte, ses comptes mail, ses messages en cache, ses agendas et ses réglages sont supprimés de cette instance. C'est définitif. Les mails restent sur les serveurs de messagerie.",
      action: 'Supprimer définitivement',
      typeLabel: `Tapez « ${name} » pour confirmer`,
    }),
  },

  done: {
    adminOn: (name: string) => `${name} est administrateur.`,
    adminOff: (name: string) => `${name} n'est plus administrateur.`,
    disable: (name: string) => `${name} est désactivé.`,
    enable: (name: string) => `${name} est réactivé.`,
    totp: (name: string) => `2FA de ${name} réinitialisée.`,
    logout: (name: string, n: number) =>
      n === 0
        ? `${name} n'avait aucune session ouverte.`
        : `${name} est déconnecté (${n} session${n > 1 ? 's' : ''}).`,
    remove: (name: string) => `${name} est supprimé.`,
  },

  signup: {
    modeTitle: 'Accès',
    mode: 'Création de compte',
    modeHint:
      'Sur invitation, seul un lien envoyé par un administrateur permet de créer un compte. Fermées : aucune création, même par invitation.',
    modes: { open: 'Ouvertes', invite: 'Sur invitation', closed: 'Fermées' },
    closedUnavailable: "« Fermées » n'est pas encore disponible sur ce serveur.",
    saved: 'Enregistré.',
    invitesTitle: 'Invitations',
    invitesHint: 'Un lien à usage unique. Il expire après le délai choisi.',
    newInvite: 'Nouvelle invitation',
    pending: 'En attente',
    history: 'Utilisées ou expirées',
    noPending: 'Aucune invitation en attente.',
    expires: (when: string) => `Expire ${when}`,
    usedBy: (name: string | null, when: string) =>
      name ? `Utilisée par ${name}, ${when}` : `Utilisée ${when}`,
    expired: (when: string) => `Expirée ${when}`,
    copy: 'Copier le lien',
    copied: 'Lien copié.',
    revoke: 'Révoquer',
    revokeConfirm: (email: string) => ({
      title: `Révoquer l'invitation de ${email} ?`,
      body: 'Le lien ne fonctionnera plus.',
      action: 'Révoquer',
    }),
    closedNote:
      'Les inscriptions sont fermées : une invitation envoyée maintenant ne permettra pas de créer un compte.',
  },

  inviteDialog: {
    title: 'Inviter quelqu’un',
    intro:
      "Un lien d'inscription est envoyé à cette adresse par le mail système. Vous pouvez aussi le copier.",
    email: 'Adresse e-mail',
    expiry: 'Expiration',
    expiries: [
      { value: 1, label: '1 jour' },
      { value: 3, label: '3 jours' },
      { value: 7, label: '7 jours' },
      { value: 30, label: '30 jours' },
    ] as const,
    submit: "Créer l'invitation",
    created: 'Invitation créée',
    sent: (email: string) => `Le lien a été envoyé à ${email}.`,
    notSent: (reason: string | null) =>
      reason
        ? `Le mail n'est pas parti : ${reason} Copiez le lien et transmettez-le vous-même.`
        : "Aucun mail système n'est configuré : copiez le lien et transmettez-le vous-même.",
    link: "Lien d'inscription",
    close: 'Fermer',
  },

  email: {
    title: 'Serveur SMTP',
    info: "Ce compte n'envoie que les mails de l'instance. Le courrier des utilisateurs part par leurs propres comptes.",
    host: 'Serveur SMTP',
    port: 'Port',
    portHint: '465 : TLS implicite. Tout autre port : STARTTLS, avec certificat vérifié.',
    user: "Nom d'utilisateur",
    pass: 'Mot de passe',
    passKept: 'Mot de passe enregistré : laissez vide pour le conserver.',
    passNone: 'Aucun mot de passe enregistré.',
    fromName: "Nom de l'expéditeur",
    fromEmail: "Adresse de l'expéditeur",
    fromEmailHint: "Par défaut, le nom d'utilisateur.",
    save: 'Enregistrer',
    saved: 'Réglages enregistrés.',
    test: 'Tester la connexion',
    testOk: 'Connexion au serveur SMTP réussie : identifiants acceptés. Aucun mail envoyé.',
    testFailed: (why: string) => `Le test a échoué : ${why}`,
    smtpOff: "L'envoi de mail est désactivé sur ce serveur (SMTP_DISABLED).",
    notConfigured: 'Aucun mail système configuré : invitations et réinitialisations ne partent pas.',
    configured: (host: string) => `Configuré : ${host}`,
    remove: 'Supprimer la configuration',
    removeConfirm: {
      title: 'Supprimer la configuration du mail système ?',
      body: "Les invitations et les réinitialisations de mot de passe ne partiront plus tant qu'un autre serveur n'est pas configuré.",
      action: 'Supprimer',
    },
    removed: 'Configuration supprimée.',
    required: 'Obligatoire.',
    badPort: 'Un port de 1 à 65535.',
  },

  ai: {
    title: 'Fournisseurs autorisés',
    info: "Ces réglages viennent des variables d'environnement du serveur, lues au démarrage : ils se changent dans le fichier .env puis en redémarrant l'instance. Chaque utilisateur active ensuite l'assistant pour lui-même.",
    readOnly: "Lecture seule : défini par l'environnement du serveur.",
    off: "L'assistant est désactivé sur cette instance, ou pour votre compte.",
    offHint:
      "Pour l'activer sur l'instance, listez au moins un fournisseur dans AI_PROVIDERS (ollama, openai-compatible, mistral, anthropic), puis redémarrez. Si c'est déjà fait, l'assistant a été désactivé pour votre utilisateur dans la page Utilisateurs.",
    variable: 'Variable',
    providersVar: 'AI_PROVIDERS',
    local: 'Local : le courrier reste chez vous',
    remote: 'Hébergé : le texte des mails est envoyé au fournisseur',
    key: 'Clé API',
    keyUser: 'Fournie par chaque utilisateur',
    keyNone: 'Aucune clé nécessaire',
    address: 'Adresse',
    addressUser: 'Donnée par chaque utilisateur',
    addressOperator: "Fixée par l'instance",
    model: 'Modèle par défaut',
    modelNone: "Aucun : l'utilisateur doit en nommer un",
    modelVar: (id: string) =>
      ({
        ollama: 'AI_OLLAMA_MODEL',
        'openai-compatible': 'AI_OPENAI_COMPATIBLE_MODEL',
        mistral: 'AI_MISTRAL_MODEL',
        anthropic: 'AI_ANTHROPIC_MODEL',
      })[id] ?? 'AI_<FOURNISSEUR>_MODEL',
    changeModel: (v: string) => `À changer avec ${v}`,
    loadError: "Impossible de lire la configuration de l'assistant.",
  },

  health: {
    servicesTitle: 'Services',
    instanceTitle: 'Instance',
    accountsTitle: 'Comptes mail',
    states: { ok: 'OK', degraded: 'Dégradé', down: 'En panne', disabled: 'Désactivé' },
    services: {
      database: 'Base de données',
      redis: 'Cache et sessions',
      engine: 'Moteur IMAP',
      idle: 'IDLE (temps réel)',
      sendQueue: "File d'envoi",
      push: 'Notifications push',
      ai: 'Assistant IA',
    } as Record<string, string>,
    version: 'Version',
    uptime: 'En service depuis',
    migrations: 'Migrations',
    migrationsValue: (applied: number, latest: string) => `${applied} appliquées, dernière ${latest}`,
    migrationsPending: (n: number) => `${n} en attente`,
    disk: 'Espace disque',
    diskValue: (free: string, total: string) => `${free} libres sur ${total}`,
    diskLow: 'Presque plein',
    overall: 'État général',
    overallOk: 'Tout fonctionne',
    overallDegraded: 'Dégradé',
    accountsOk: (n: number) => `${n} compte${n > 1 ? 's' : ''}, tous synchronisés.`,
    accountsFailing: (n: number) => `${n} compte${n > 1 ? 's' : ''} en échec`,
    noAccounts: 'Aucun compte mail configuré.',
    mode: { idle: 'IDLE', poll: 'Relevé périodique' } as Record<string, string>,
    lastSync: (when: string | null) => (when ? `Dernière synchro ${when}` : 'Jamais synchronisé'),
    noDetail:
      "Le serveur n'expose pas encore le détail des services : seuls la version et les comptes en échec sont affichés.",
    refresh: 'Actualiser',
    loadError: "Impossible de lire l'état de l'instance.",
    unknownAccount: 'Compte',
  },

  audit: {
    title: 'Événements',
    filter: 'Type',
    filters: { all: 'Tout', signin: 'Connexions', admin: 'Actions admin', failed: 'Échecs' },
    none: 'Aucun événement.',
    more: 'Afficher plus',
    by: (actor: string) => `par ${actor}`,
    failed: 'Échec',
    ok: 'Réussi',
    events: {
      login: 'Connexion',
      login_failed: 'Connexion refusée',
      logout: 'Déconnexion',
      register: 'Inscription',
      password_change: 'Mot de passe changé',
      password_reset: 'Mot de passe réinitialisé',
      totp_enable: '2FA activée',
      totp_disable: '2FA désactivée',
      passkey_login: "Connexion par clé d'accès",
      admin_user_update: 'Utilisateur modifié',
      admin_user_delete: 'Utilisateur supprimé',
      admin_user_create: 'Utilisateur créé',
      admin_user_disable: 'Utilisateur désactivé',
      admin_user_enable: 'Utilisateur réactivé',
      admin_sessions_revoke: 'Sessions fermées',
      admin_totp_disable: '2FA réinitialisée',
      admin_password_set: 'Mot de passe défini',
      admin_settings_update: 'Réglages de l’instance modifiés',
      admin_invite_create: 'Invitation créée',
      admin_invite_delete: 'Invitation révoquée',
    } as Record<string, string>,
  },
};

/** « 2 déc. 2026 ». */
export function day(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString('fr-CH', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** « 2 déc., 14:05 ». */
export function dayTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString('fr-CH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** « dans 3 jours », « dans 5 h » : when something will happen, from an ISO time. */
export function within(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (Number.isNaN(ms)) return iso;
  const h = Math.round(ms / 3_600_000);
  if (h < 1) return 'dans moins d’une heure';
  if (h < 24) return `dans ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'demain' : `dans ${d} jours`;
}

/** 12.3 Go, 840 Mo. */
export function bytes(n: number): string {
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1).replace('.', ',')} ${units[i]}`;
}

/** « 3 j 4 h », « 5 h 12 min ». */
export function duration(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d} j ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  return `${m} min`;
}
