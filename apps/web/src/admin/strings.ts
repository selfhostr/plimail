// Texts of the instance administration. They move to the app's i18n with the rest of `src/strings.ts`.
import { defineStrings, formatDate, formatNumber } from '../i18n/core.ts';

import { type AdminSectionId, adminTitle } from './sections.ts';

export { type AdminSectionId, adminSectionIds, isAdminSectionId } from './sections.ts';

export const ad = defineStrings('admin.strings.ad', {
  title: adminTitle,
  sections: {
    users: 'Utilisateurs',
    signup: 'Inscriptions',
    email: 'E-mail système',
    oauth: 'Google et Microsoft',
    backup: 'Sauvegarde',
    ai: 'Assistant IA',
    health: 'Santé',
    audit: "Journal d'audit",
    chat: 'Organisations',
  } satisfies Record<AdminSectionId, string>,
  hints: {
    users: 'Les comptes de cette instance : rôles, double authentification, sessions et suppression.',
    signup: 'Qui peut créer un compte, et les invitations envoyées.',
    backup: "Télécharger une sauvegarde de la configuration de l'instance, ou la restaurer.",
    ai: "Le compte d'assistant IA de l'instance, son modèle, et si chacun peut brancher le sien.",
    email:
      "Le compte SMTP par lequel l'instance envoie ses propres mails : invitations et réinitialisations.",
    oauth:
      'Les apps OAuth qui permettent d’ajouter un compte Gmail ou Microsoft 365 sans mot de passe, avec « Se connecter avec Google » ou « Microsoft ».',
    health:
      "L'état de chaque service et des comptes mail. Un compte en échec s'affiche ici, jamais en silence.",
    audit: 'Les connexions et les actions des administrateurs, les plus récentes en premier.',
    chat: 'Les organisations des Discussions : leurs membres se voient et peuvent discuter entre eux.',
  } satisfies Record<AdminSectionId, string>,

  denied: {
    title: 'Accès réservé',
    body: "Cette page est réservée aux administrateurs de l'instance. Demandez à un administrateur si vous avez besoin d'y accéder.",
    back: 'Retour aux réglages',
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

  oauth: {
    configured: 'Configuré',
    notConfigured: 'Non configuré',
    fromEnv: (vars: string) =>
      `Repris des variables d'environnement du serveur (${vars}). Ce que vous enregistrez ici les remplace.`,
    redirect: 'URI de redirection',
    redirectHint: 'À coller telle quelle chez le fournisseur.',
    noRedirect:
      "La connexion ne peut pas être proposée : APP_URL, sur le serveur, doit être l'adresse https de Plimail.",
    copy: "Copier l'URI",
    copied: 'URI copiée.',
    copyFailed: "Le navigateur a refusé la copie : sélectionnez l'URI à la main.",
    clientId: 'ID client',
    secret: 'Code secret du client',
    secretSaved: 'Code secret enregistré',
    secretHidden: "Il n'est jamais réaffiché.",
    replace: 'Remplacer',
    keep: 'Garder celui enregistré',
    secretMsHint: 'Recommandé. Sans secret, Plimail se connecte en client public.',
    tenant: 'Tenant',
    tenantHint:
      "common : comptes professionnels et personnels. Sinon organizations, un domaine ou l'ID de l'annuaire.",
    save: 'Enregistrer',
    saved: 'Enregistré. Le changement vaut tout de suite, sans redémarrage.',
    remove: 'Supprimer',
    removeConfirm: {
      title: (name: string) => `Supprimer le client ${name} ?`,
      body: "Plimail reprend celui des variables d'environnement s'il y en a un. Sinon le bouton de connexion disparaît et les comptes déjà connectés ne peuvent plus renouveler leur accès.",
      action: 'Supprimer',
    },
    removed: 'Client supprimé.',
    required: 'Obligatoire.',
    secretRequired: 'Google demande le code secret du client.',
    badTenant: "Un ID d'annuaire, un domaine, common ou organizations.",
    scopes: 'Autorisations que Plimail demande :',
    googleHelp: "Créer l'app chez Google",
    googleSteps: [
      'Dans Google Cloud Console, créez un projet ou choisissez-en un.',
      "Google Auth Platform › Image de marque : donnez le nom de l'app et une adresse d'assistance. Audience : Externe, ou Interne pour un Google Workspace.",
      'Accès aux données › Ajouter des champs d’application : ajoutez les autorisations listées ci-dessous.',
      'Clients › Créer un client : type « Application Web », et l’URI de redirection ci-dessus dans « URI de redirection autorisés ».',
      "Copiez l'ID client et le code secret dans ce formulaire, puis enregistrez.",
      "Publiez l'app (Audience › Publier). En mode Test, Google coupe l'accès au bout de 7 jours et seuls les utilisateurs de test peuvent se connecter.",
    ],
    microsoftHelp: "Créer l'app chez Microsoft",
    microsoftSteps: [
      "Dans le portail Azure, Microsoft Entra ID › Inscriptions d'applications › Nouvelle inscription.",
      "Types de comptes : comptes d'un annuaire et comptes Microsoft personnels pour accepter aussi Outlook.com. Le tenant common convient alors.",
      "URI de redirection : plateforme « Web », l'URI ci-dessus.",
      'Autorisations des API › Ajouter une autorisation › Microsoft Graph › Autorisations déléguées : ajoutez celles listées ci-dessous.',
      'Certificats et secrets › Nouveau secret client : copiez sa valeur (pas son ID). Notez sa date d’expiration.',
      "Copiez l'ID d'application (client) depuis la vue d'ensemble, puis enregistrez.",
      "Pour l'envoi, SMTP AUTH doit être autorisé sur les boîtes aux lettres Exchange Online.",
    ],
  },

  backup: {
    confirmTitle: 'Confirmer votre identité',
    confirmInfo:
      "Une sauvegarde contient les identifiants de tous les comptes et une restauration remplace toute l'instance : confirmez que c'est bien vous. La confirmation vaut 5 minutes, dans cette session.",
    confirmedUntil: (time: string) => `Identité confirmée jusqu'à ${time}.`,
    password: 'Mot de passe',
    totp: 'Code de double authentification',
    totpHint: 'Le code à 6 chiffres de votre application. Chaque code ne sert qu’une fois.',
    confirm: 'Confirmer',
    totpSetup:
      "L'instance exige la double authentification et vous ne l'avez pas encore activée. Activez-la dans Réglages, Sécurité, puis revenez ici.",
    oidc: "Votre compte n'a pas de mot de passe (ou la connexion par mot de passe est coupée) : une sauvegarde ou une restauration n'est pas possible depuis ce compte.",
    needConfirm: "Confirmez d'abord votre identité.",

    exportTitle: 'Télécharger une sauvegarde',
    exportInfo:
      "Réglages, utilisateurs, comptes mail, règles, agendas et contacts. Le courrier n'est pas inclus : il se resynchronise depuis les serveurs IMAP.",
    secrets: 'Inclure les mots de passe et les clés',
    secretsHint:
      'Sans eux, personne ne peut se reconnecter aux comptes mail après la restauration : chaque mot de passe est à ressaisir.',
    passphrase: 'Phrase secrète',
    passphraseHint:
      '12 caractères au moins. Elle signe la sauvegarde et chiffre les secrets. Plimail ne la garde pas : perdue, la sauvegarde ne se restaure plus.',
    passphraseAgain: 'Confirmer la phrase secrète',
    tooShort: 'Au moins 12 caractères.',
    mismatch: 'Les deux phrases ne correspondent pas.',
    prepare: 'Préparer la sauvegarde',
    ready: 'Sauvegarde prête',
    readyHint: (size: string, secs: number) =>
      `${size}. Le lien ne marche qu'une fois, pendant ${secs} secondes.`,
    download: 'Télécharger la sauvegarde',
    contents: 'Contenu',
    withSecrets: 'Avec secrets',
    withoutSecrets: 'Sans secrets',

    restoreTitle: 'Restaurer une sauvegarde',
    restoreInfo:
      "La restauration remplace les utilisateurs, comptes, règles, agendas et réglages de cette instance par ceux de la sauvegarde. Rien n'est écrit avant votre dernière confirmation.",
    file: 'Fichier de sauvegarde',
    fileHint: '.tar.gz téléchargé depuis une instance Plimail.',
    restorePassphrase: 'Phrase secrète de la sauvegarde',
    analyse: 'Analyser',
    analysing: 'Analyse…',
    previewTitle: 'Ce que la restauration fera',
    previewHint: 'Aucune écriture pour le moment.',
    createdAt: 'Sauvegarde du',
    version: 'Version',
    includesSecrets: 'Secrets',
    toRestore: 'Données restaurées',
    toRemove: 'Données remplacées',
    nothingToRemove: 'Rien',
    alreadyRestored: "Cette sauvegarde est déjà celle de l'instance : la restaurer ne changerait rien.",
    staysSignedIn: 'Vous restez connecté.',
    signsOut: 'Vous serez déconnecté : aucun administrateur de même nom dans la sauvegarde.',
    restore: 'Restaurer…',
    restoreConfirm: {
      title: "Remplacer toute l'instance ?",
      body: 'Les utilisateurs, comptes, règles, agendas et réglages actuels sont supprimés puis remplacés par ceux de la sauvegarde. Cette opération est définitive.',
      bodyWipe: (n: number) =>
        `Les utilisateurs, comptes, règles, agendas et réglages actuels sont supprimés puis remplacés par ceux de la sauvegarde, dont ${n} autre${n > 1 ? 's' : ''} utilisateur${n > 1 ? 's' : ''} que vous. Cette opération est définitive.`,
      word: 'RESTAURER',
      typeLabel: 'Tapez « RESTAURER » pour confirmer',
      action: 'Remplacer et restaurer',
    },
    running: 'Restauration en cours…',
    progress: (kind: string, rows: number) => `${kind} : ${rows}`,
    done: (rows: number) => `Restauration terminée : ${rows} enregistrement${rows > 1 ? 's' : ''}.`,
    doneNothing: 'Rien à restaurer : la sauvegarde est déjà celle de l’instance.',
    doneSignedOut: 'Vous avez été déconnecté.',
    reload: "Recharger l'application",
    signIn: 'Se reconnecter',

    kinds: {
      users: 'Utilisateurs',
      system: 'Réglages',
      signatures: 'Signatures',
      accounts: 'Comptes mail',
      rules: 'Règles',
      calendars: 'Agendas',
      contacts: 'Contacts',
      pgp: 'Clés PGP',
      scheduled: 'Envois programmés',
      snoozed: 'Mails reportés',
    } as Record<string, string>,
    warnings: {
      no_secrets:
        'Sans secrets : les comptes mail demanderont leur mot de passe, la 2FA sera désactivée et la connexion SSO coupée.',
      undecryptable_secrets:
        'Des valeurs ne se déchiffrent pas avec la clé de cette instance : elles ont été laissées de côté.',
      passkeys_excluded:
        "Les clés d'accès ne sont jamais sauvegardées : chacun devra en enregistrer de nouvelles.",
      signed_out: 'Vous serez déconnecté après la restauration.',
      other_version: "Cette sauvegarde vient d'une autre version de Plimail.",
    } as Record<string, string>,
    errors: {
      reauth_required: "Confirmez d'abord votre identité.",
      job_running: 'Une sauvegarde ou une restauration est déjà en cours. Réessayez quand elle est finie.',
      weak_passphrase: 'La phrase secrète est trop courte : 12 caractères au moins.',
      backup_failed: "La sauvegarde a échoué. Rien n'a été modifié.",
      unclassified:
        "La sauvegarde est impossible tant qu'une mise à jour de la base n'est pas prise en compte (voir les journaux du serveur).",
      invalid_backup: "Ce fichier n'est pas une sauvegarde Plimail valide. Rien n'a été modifié.",
      unsupported_format:
        "Cette sauvegarde vient d'une version plus récente de Plimail. Mettez l'instance à jour.",
      tampered: 'Le fichier est altéré ou la phrase secrète est fausse. Rien n’a été modifié.',
      passphrase_required: 'Cette sauvegarde contient des secrets : saisissez sa phrase secrète.',
      wrong_passphrase: 'Phrase secrète incorrecte.',
      too_large: 'Le fichier est trop gros pour cette instance.',
      plan_changed: "Le fichier ou l'instance a changé depuis l'analyse. Analysez de nouveau.",
      wipe_required: 'Confirmez le remplacement des autres utilisateurs.',
      unsupported_type: 'Le fichier doit être une archive .tar.gz.',
    } as Record<string, string>,
  },

  ai: {
    title: "Compte de l'instance",
    info: "Le compte que tous les utilisateurs de l'instance utilisent pour l'assistant, avec son modèle : un utilisateur ne peut pas le changer. Chacun active encore l'assistant pour lui-même, et rien n'est envoyé tant qu'il est désactivé.",
    fromEnvironment: "Valeurs par défaut lues dans l'environnement du serveur",
    environmentNote:
      "Ces valeurs viennent des variables d'environnement (AI_PROVIDERS, AI_*_MODEL, AI_*_URL). Dès le premier changement enregistré ici, ce sont les réglages de cette page qui comptent.",
    state: 'État',
    ready: 'Prêt : les utilisateurs peuvent s’en servir',
    notReady: (missing: string) => `Incomplet : ${missing}`,
    missingProvider: 'aucun fournisseur',
    missingAddress: 'adresse manquante',
    missingModel: 'modèle manquant',
    missingKey: 'clé manquante',
    provider: 'Fournisseur',
    none: 'Aucun',
    local: 'sur ce serveur',
    address: 'Adresse du serveur',
    addressHint:
      "En https, sur une adresse publique. Un service privé (un Ollama voisin) se déclare dans l'environnement du serveur (AI_OLLAMA_URL, AI_OPENAI_COMPATIBLE_URL).",
    model: 'Modèle imposé',
    modelHint: (defaultModel: string | null) =>
      defaultModel
        ? `Le modèle de tous ceux qui utilisent le compte de l'instance. Par défaut : ${defaultModel}.`
        : "Le modèle de tous ceux qui utilisent le compte de l'instance. Obligatoire : ce fournisseur n'en a pas par défaut.",
    modelRequired: 'Nom du modèle',
    keyHint:
      "Enregistrée sur le serveur et chiffrée. Elle n'est jamais réaffichée, ni ici ni aux utilisateurs. Changer de fournisseur ou d'adresse l'efface.",
    personalTitle: 'Comptes personnels',
    allowPersonal: 'Autoriser les comptes personnels',
    allowPersonalHint:
      "Chaque utilisateur peut alors brancher son propre compte (son fournisseur, sa clé, son modèle) dans ses réglages et l'utiliser à la place de celui de l'instance. Désactivé, tout le monde utilise le compte de l'instance.",
    personalProviders: 'Fournisseurs proposés',
    personalNone: 'Aucun',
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
      account_deletion_scheduled: 'Suppression de compte programmée',
      account_deletion_cancelled: 'Suppression de compte annulée',
      account_deletion_fail: 'Suppression de compte refusée',
      account_deleted: 'Compte supprimé à la demande de son utilisateur',
      admin_user_create: 'Utilisateur créé',
      admin_user_disable: 'Utilisateur désactivé',
      admin_user_enable: 'Utilisateur réactivé',
      admin_sessions_revoke: 'Sessions fermées',
      admin_totp_disable: '2FA réinitialisée',
      admin_password_set: 'Mot de passe défini',
      admin_settings_update: 'Réglages de l’instance modifiés',
      admin_ai_update: 'Assistant IA de l’instance modifié',
      admin_invite_create: 'Invitation créée',
      admin_invite_delete: 'Invitation révoquée',
    } as Record<string, string>,
  },

  fmt: {
    lessThanHour: 'dans moins d’une heure',
    inHours: (h: number) => `dans ${h} h`,
    tomorrow: 'demain',
    inDays: (d: number) => `dans ${d} jours`,
    units: ['o', 'Ko', 'Mo', 'Go', 'To'],
    daysHours: (d: number, h: number) => `${d} j ${h} h`,
    hoursMinutes: (h: number, m: number) => `${h} h ${m} min`,
    minutes: (m: number) => `${m} min`,
  },
});

/** « 2 déc. 2026 ». */
export function day(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatDate(d, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** « 2 déc., 14:05 ». */
export function dayTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : formatDate(d, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** « dans 3 jours », « dans 5 h » : when something will happen, from an ISO time. */
export function within(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso) - now;
  if (Number.isNaN(ms)) return iso;
  const h = Math.round(ms / 3_600_000);
  if (h < 1) return ad.fmt.lessThanHour;
  if (h < 24) return ad.fmt.inHours(h);
  const d = Math.round(h / 24);
  return d === 1 ? ad.fmt.tomorrow : ad.fmt.inDays(d);
}

/** 12.3 Go, 840 Mo. */
export function bytes(n: number): string {
  const units = ad.fmt.units;
  let v = n;
  let i = 0;
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000;
    i++;
  }
  const num =
    v >= 100 || i === 0
      ? String(Math.round(v))
      : formatNumber(v, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${num} ${units[i]}`;
}

/** « 3 j 4 h », « 5 h 12 min ». */
export function duration(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return ad.fmt.daysHours(d, h);
  if (h > 0) return ad.fmt.hoursMinutes(h, m);
  return ad.fmt.minutes(m);
}
