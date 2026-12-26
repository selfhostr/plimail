// Texts of the instance administration. They move to the app's i18n with the rest of `src/strings.ts`.
import { defineStrings, formatDate, formatNumber } from '../i18n/core.ts';

export const ad = defineStrings('admin.strings.ad', {
  denied: {
    title: 'Accès réservé',
    body: "Cette page est réservée aux administrateurs de l'instance. Demandez à un administrateur si vous avez besoin d'y accéder.",
    back: 'Retour aux réglages',
  },

  users: {
    list: 'Utilisateurs',
    columns: ['Nom', 'Adresse', 'Rôle', 'Dernière visite', 'Double authentification'],
    search: (n: number | null) => (n ? `Rechercher parmi ${n} utilisateurs` : 'Rechercher un utilisateur'),
    create: 'Créer un utilisateur',
    invite: 'Inviter',
    more: 'Afficher plus',
    none: 'Aucun utilisateur ne correspond à cette recherche.',
    you: 'vous',
    admin: 'Administrateur',
    member: 'Membre',
    disabled: 'Désactivé',
    active: 'Actif',
    totp: 'Double authentification',
    totpOn: 'Activée',
    totpOff: 'Absente',
    noTotp: 'Sans double authentification',
    lastSeen: (when: string | null) => (when ? `Vu ${when}` : 'Jamais connecté'),
    never: 'Jamais',
    created: (when: string) => `Créé le ${when}`,
    actions: (name: string) => `Actions pour ${name}`,
    makeAdmin: 'Rendre administrateur',
    removeAdmin: 'Retirer le rôle administrateur',
    disable: 'Désactiver',
    enable: 'Réactiver',
    resetTotp: 'Réinitialiser la double authentification',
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
      body: "Sa double authentification et ses jetons d'API sont supprimés, et tous ses appareils sont déconnectés. Il pourra se connecter avec son seul mot de passe puis réactiver la 2FA.",
      action: 'Réinitialiser',
    }),
    logout: (name: string) => ({
      title: `Déconnecter ${name} ?`,
      body: "Toutes ses sessions sont fermées, sur tous ses appareils. Ses clés d'accès et ses jetons d'API sont retirés. Il devra se reconnecter avec son mot de passe.",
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
    mode: 'Création de compte',
    accounts: 'Nouveaux comptes',
    modes: { open: 'Tout le monde', invite: 'Sur invitation', closed: 'Personne' },
    saved: 'Enregistré.',
    newInvite: 'Inviter',
    pending: 'Invitations en attente',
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
    title: 'Compte d’envoi',
    sender: 'Expéditeur',
    trial: 'Essai',
    host: 'Serveur SMTP',
    port: 'Port',
    portHint: '465 : TLS. Tout autre port : STARTTLS.',
    user: "Nom d'utilisateur",
    pass: 'Mot de passe',
    passStored: 'Enregistré',
    servers: 'Serveurs acceptés',
    localAllow: 'Autoriser les serveurs du réseau local',
    localHint:
      'Tous les utilisateurs pourront alors faire connecter Plimail aux machines de votre réseau (mail, agendas, contacts) : n’activez que si l’un de vos serveurs s’y trouve.',
    localRefused:
      'Ce serveur est sur un réseau local. Activez d’abord « Autoriser les serveurs du réseau local » plus bas.',
    plainAllow: 'Accepter les serveurs de mail sans chiffrement',
    plainHint:
      'Pour un serveur de votre propre réseau qui ne sait pas chiffrer. Pour un serveur sur Internet, chaque compte doit aussi l’accepter : son mot de passe et son courrier circulent alors en clair.',
    passAgain: 'Saisissez de nouveau le mot de passe : le serveur, le port ou l’utilisateur a changé.',
    fromName: "Nom de l'expéditeur",
    fromEmail: "Adresse de l'expéditeur",
    fromEmailHint: 'Le nom d’utilisateur',
    save: 'Enregistrer',
    saved: 'Réglages enregistrés.',
    testOk: 'Connexion au serveur SMTP réussie : identifiants acceptés. Aucun mail envoyé.',
    testFailed: (why: string) => `Le test a échoué : ${why}`,
    lastFailed: (why: string) => `Le dernier envoi a échoué : ${why}`,
    lastFailedOther: 'Le dernier envoi a échoué. Lancez le test pour en voir la raison.',
    noStarttls: 'ce serveur n’offre pas la connexion chiffrée (STARTTLS), donc rien n’est envoyé.',
    noStarttlsOut:
      'Choisissez un serveur qui chiffre (port 587 ou 465), ou activez « Accepter les serveurs de mail sans chiffrement » ci-dessous (seulement pour un serveur de votre réseau).',
    notConfigured: 'Les invitations ne partent pas.',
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

  backup: {
    confirmTitle: 'Confirmer votre identité',
    password: 'Mot de passe',
    totp: 'Code de double authentification',
    confirm: 'Confirmer',
    totpSetup:
      "L'instance exige la double authentification et vous ne l'avez pas encore activée. Activez-la dans Réglages, Sécurité et données, puis revenez ici.",
    oidc: "Votre compte n'a pas de mot de passe (ou la connexion par mot de passe est coupée) : une sauvegarde ou une restauration n'est pas possible depuis ce compte.",

    exportTitle: 'Télécharger',
    exportRow: 'Sauvegarde des réglages',
    exportStart: 'Télécharger',
    exportInfo:
      'Avec les salons de la Messagerie. Les messages privés n’y sont que si vous incluez les mots de passe et les clés. Les mails n’y sont pas.',
    chatInside:
      'Les conversations de la Messagerie sont dans la sauvegarde, messages privés compris : qui a le fichier et la phrase secrète peut tout lire. Gardez-les séparément.',
    chatChannelsInside:
      'Les messages privés de la Messagerie ne seront pas dans cette sauvegarde, seulement les salons : seule la sauvegarde complète, avec mots de passe et clés, les contient.',
    chatFiles: 'Inclure les fichiers de la Messagerie',
    chatFilesHint:
      'Sans eux, la sauvegarde est plus légère. Après la restauration, chaque message dira quels fichiers manquent.',
    chatFilesSize: (files: string, max: string) =>
      `Ces fichiers font ${files}, et ce serveur restaure ${max} au plus.`,
    chatFilesOver: (files: string, max: string) =>
      `Ces fichiers font ${files}, et ce serveur restaure ${max} au plus : il ne pourrait pas restaurer cette sauvegarde. Faites-la sans eux, ou augmentez BACKUP_MAX_BYTES dans la configuration du serveur (.env).`,
    orWithoutChatFiles: 'Vous pouvez aussi la refaire sans les fichiers de la Messagerie.',
    secrets: 'Inclure mots de passe et clés',
    secretsHint:
      'Sans eux, chaque mot de passe mail sera à ressaisir après la restauration, et les webhooks et bots de la Messagerie seront à refaire ou à réactiver.',
    passphrase: 'Phrase secrète',
    passphraseHint: 'Elle chiffre tout le fichier. Perdue, la sauvegarde est inutilisable.',
    passphraseMin: '12 caractères au moins',
    passphraseAgain: 'Confirmer la phrase secrète',
    tooShort: 'Au moins 12 caractères.',
    mismatch: 'Les deux phrases ne correspondent pas.',
    prepare: 'Préparer la sauvegarde',
    ready: 'Sauvegarde prête',
    readyHint: (size: string, mins: number) =>
      `${size}. Le lien ne marche qu'une fois, pendant ${mins} minutes.`,
    download: 'Télécharger la sauvegarde',
    contents: 'Contenu',
    withSecrets: 'Avec secrets',
    withoutSecrets: 'Sans secrets',

    restoreTitle: 'Restaurer',
    restoreRow: 'Depuis un fichier',
    restoreStart: 'Choisir un fichier',
    restoreInfo: 'Remplace tout ce qui est sur ce serveur.',
    file: 'Fichier de sauvegarde',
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
    doneSignedOut:
      "Vous avez été déconnecté : la sauvegarde ne contient pas d'administrateur du nom de votre compte. Reconnectez-vous avec un compte de la sauvegarde.",
    runningTitle: 'Restauration en cours',
    keepOpen: 'Gardez cette page ouverte jusqu’à la fin.',
    slow: 'La restauration peut prendre plusieurs minutes. Pendant ce temps, Plimail répond mal ou pas du tout, pour tout le monde.',
    elsewhere:
      'Une sauvegarde est en cours de restauration dans un autre onglet. Cette page se rechargera d’elle-même à la fin.',
    lostTitle: 'Réponse perdue',
    lost: 'La connexion au serveur s’est coupée : la restauration a peut-être été faite. Continuez pour voir l’état du serveur.',
    doneTitle: 'Restauration terminée',
    doneNothingTitle: 'Rien à restaurer',
    doneSignedIn: 'Vous restez connecté. Les autres utilisateurs doivent se reconnecter.',
    continue: 'Continuer',
    reload: "Recharger l'application",
    signIn: 'Se reconnecter',

    nobodyBack: (names: string) =>
      `Restauration refusée : après elle, plus personne ne pourrait administrer ce serveur. Aucun administrateur de la sauvegarde ne pourrait se connecter, et aucun ne porte votre nom d’utilisateur. Faites une sauvegarde qui inclut les mots de passe et les clés${names ? `, ou créez sur ce serveur un administrateur du même nom qu’un de ceux de la sauvegarde (${names}), puis restaurez en étant connecté avec lui` : ''}.`,
    overLimit: (content: boolean, size: string, max: string, setting: string) =>
      `${content ? 'Le contenu de cette sauvegarde' : 'Ce fichier'} fait ${size}, et ce serveur restaure ${max} au plus. Pour pouvoir le restaurer, mettez ${setting} (ou plus) dans la configuration du serveur (.env), puis redémarrez-le.`,
    named: (text: string, names: string, more: number) =>
      `${text} : ${names}${more > 0 ? ` et ${more} autre${more > 1 ? 's' : ''}` : ''}.`,
    kinds: {
      users: 'Utilisateurs',
      system: 'Réglages',
      signatures: 'Signatures',
      accounts: 'Comptes mail',
      rules: 'Règles',
      calendars: 'Agendas',
      events: 'Événements',
      shares: 'Partages d’agenda',
      contacts: 'Contacts',
      pgp: 'Clés PGP',
      scheduled: 'Envois programmés',
      snoozed: 'Mails reportés',
      conversations: 'Conversations',
      messages: 'Messages de la Messagerie',
      chatFiles: 'Fichiers de la Messagerie',
    } as Record<string, string>,
    warnings: {
      no_secrets:
        'Sans secrets : les comptes mail demanderont leur mot de passe, la 2FA sera désactivée et la connexion SSO coupée. Les webhooks de la Messagerie seront à recréer et ses bots, désactivés, à relancer avec un nouveau jeton. Juste après la restauration, vous aurez cinq minutes pour définir votre mot de passe, puis ceux des autres, dans Utilisateurs.',
      undecryptable_secrets:
        'Des valeurs ne se déchiffrent pas avec la clé de cette instance : elles ont été laissées de côté.',
      passkeys_excluded:
        "Les clés d'accès ne sont jamais sauvegardées : chacun devra en enregistrer de nouvelles.",
      signed_out: 'Vous serez déconnecté après la restauration.',
      goes_back:
        'Tout revient au jour de la sauvegarde : mots de passe, double authentification, administrateurs, règles, transferts et partages. Ce qui a été changé ou supprimé depuis revient aussi.',
      goes_back_no_secrets:
        'Tout sauf les mots de passe revient au jour de la sauvegarde : administrateurs, règles, transferts et partages. Ce qui a été changé ou supprimé depuis revient aussi.',
      admins_back: 'Seront administrateurs, et ne le sont pas aujourd’hui',
      users_back: 'Reviennent, alors que leur compte n’existe plus ici',
      passwords_back: 'Leur mot de passe du jour de la sauvegarde remarche, l’actuel ne marche plus',
      two_factor_off: 'N’auront plus la double authentification',
      accounts_renamed: 'Des comptes changent de nom et prennent celui de la sauvegarde',
      accounts_renamed_apart:
        'Des comptes changent de nom, prennent celui de la sauvegarde et perdent leurs messages privés de ce serveur, sauf si vous leur donnez d’abord ce nom ici',
      recovery_back: 'Leur adresse de secours redevient celle de la sauvegarde',
      forwards_back: 'Des règles transféreront de nouveau le courrier',
      sensitive_settings:
        'Des réglages de sécurité de ce serveur changent (inscription, connexion, SSO, e-mail système, assistant) : vérifiez-les après la restauration.',
      not_encrypted:
        'Ce fichier vient d’une version plus ancienne : les contacts, les agendas et la liste des utilisateurs s’y lisent sans la phrase secrète. Faites une nouvelle sauvegarde après la restauration et supprimez ce fichier.',
      scheduled_paused:
        'Les envois programmés reviennent en pause : certains sont peut-être déjà partis. Chacun choisit ceux qui partent encore.',
      only_you:
        'Après la restauration, plus aucun administrateur ne pourra se connecter. Vous restez connecté : avant de vous déconnecter, définissez votre mot de passe dans Utilisateurs et vérifiez l’e-mail système.',
      admins_no_way: 'Administrateurs qui ne pourront pas se connecter',
      chat_deleted:
        'Cette sauvegarde date d’avant l’ajout de la Messagerie aux sauvegardes : toutes les conversations de ce serveur seront supprimées définitivement, et aucune ne reviendra.',
      chat_absent:
        'Cette sauvegarde date d’avant l’ajout de la Messagerie aux sauvegardes : elle ne contient aucune conversation.',
      chat_goes_back:
        'La Messagerie revient au jour de la sauvegarde : les messages et les fichiers envoyés depuis seront supprimés définitivement.',
      chat_files_lost:
        'Tous les fichiers de la Messagerie qui sont sur ce serveur seront supprimés définitivement : cette sauvegarde a été faite sans les fichiers, aucun ne reviendra.',
      chat_no_files:
        'Les fichiers de la Messagerie ne sont pas dans cette sauvegarde : après la restauration, les messages n’en donneront que le nom.',
      chat_teams_go_back:
        'Les salons de la Messagerie reviennent au jour de la sauvegarde : les messages et les fichiers qui y ont été envoyés depuis seront supprimés définitivement.',
      chat_team_files_lost:
        'Tous les fichiers des salons de la Messagerie qui sont sur ce serveur seront supprimés définitivement : cette sauvegarde a été faite sans les fichiers, aucun ne reviendra.',
      chat_private_lost:
        'Les messages privés de ce serveur seront supprimés définitivement : cette sauvegarde ne connaît pas leurs participants. Seule une sauvegarde complète les contient.',
      chat_private_some_lost:
        'Une partie des messages privés de ce serveur sera supprimée définitivement : ceux dont cette sauvegarde ne connaît aucun participant. Les autres restent. Seule une sauvegarde complète les contient tous.',
      chat_private_kept:
        'Les messages privés ne sont pas dans cette sauvegarde : ceux de ce serveur restent en place.',
      chat_private_absent:
        'Les messages privés ne sont pas dans cette sauvegarde : seule une sauvegarde complète les contient.',
      chat_private_left_out:
        'Les salons de la Messagerie sont dans ce fichier, pas les messages privés : seule la sauvegarde complète, avec mots de passe et clés, les contient.',
      chat_included:
        'Les conversations de la Messagerie sont dans ce fichier, messages privés compris : qui a le fichier et la phrase secrète peut tout lire.',
      other_version: "Cette sauvegarde vient d'une autre version de Plimail.",
    } as Record<string, string>,
    errors: {
      reauth_required: "Confirmez d'abord votre identité.",
      means_too_new:
        'Ce moyen a été changé il y a moins d’une heure : il ne peut pas encore confirmer votre identité. Utilisez une clé d’accès plus ancienne ou réessayez plus tard.',
      job_running: 'Une sauvegarde ou une restauration est déjà en cours. Réessayez quand elle est finie.',
      weak_passphrase: 'La phrase secrète est trop courte : 12 caractères au moins.',
      backup_failed: "La sauvegarde a échoué. Rien n'a été modifié.",
      disk_full:
        'Le disque de la base de données est plein : rien n’a été modifié. Il faut y garder libre jusqu’à trois fois la taille de la sauvegarde. Libérez de la place, ou faites la sauvegarde sans les fichiers de la Messagerie.',
      upload_stalled:
        'Le fichier a cessé d’arriver : rien n’a été modifié. Vérifiez la connexion et recommencez.',
      chat_files_too_large:
        'Avec les fichiers de la Messagerie, la sauvegarde dépasserait 2 Go : aucun serveur ne pourrait la restaurer. Faites-la sans ces fichiers.',
      unclassified:
        "La sauvegarde est impossible tant qu'une mise à jour de la base n'est pas prise en compte (voir les journaux du serveur).",
      invalid_backup: "Ce fichier n'est pas une sauvegarde Plimail valide. Rien n'a été modifié.",
      unsupported_format:
        "Cette sauvegarde vient d'une version plus récente de Plimail. Mettez l'instance à jour.",
      tampered: 'Le fichier est altéré ou la phrase secrète est fausse. Rien n’a été modifié.',
      passphrase_required: 'Saisissez la phrase secrète de cette sauvegarde.',
      wrong_passphrase: 'Phrase secrète incorrecte.',
      too_large: 'Le fichier est trop gros pour cette instance.',
      plan_changed: "Le fichier ou l'instance a changé depuis l'analyse. Analysez de nouveau.",
      wipe_required: 'Confirmez le remplacement des autres utilisateurs.',
      unsupported_type: 'Le fichier doit être une archive .tar.gz.',
    } as Record<string, string>,
  },

  ai: {
    title: 'Assistant IA',
    environmentNote: 'Lu dans la configuration du serveur',
    missingProvider: 'Aucun fournisseur',
    missingAddress: 'Adresse manquante',
    missingModel: 'Modèle manquant',
    missingKey: 'Clé manquante',
    provider: 'Fournisseur',
    none: 'Aucun',
    local: 'sur ce serveur',
    address: 'Adresse',
    allowPersonal: 'Autoriser chacun à utiliser son propre compte',
    dailyLimit: 'Questions par personne et par jour',
    noLimit: 'Sans limite',
    loadError: "Impossible de lire la configuration de l'assistant.",
  },

  health: {
    servicesTitle: 'Services',
    instanceTitle: 'Serveur',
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
    accountsOk: (n: number) => `${n} compte${n > 1 ? 's' : ''}, tous synchronisés`,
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
      admin_system_email_update: 'Mail système modifié',
      admin_system_email_delete: 'Mail système supprimé',
      admin_microsoft_update: 'Application Microsoft modifiée',
      admin_microsoft_delete: 'Application Microsoft retirée',
      admin_invite_create: 'Invitation créée',
      admin_invite_delete: 'Invitation révoquée',
      admin_audit_export: 'Journal d’audit téléchargé',
      admin_mail_add: 'Compte mail ajouté',
      admin_mail_update: 'Compte mail modifié',
      admin_mail_test: 'Compte mail testé',
      admin_mail_sync: 'Compte mail resynchronisé',
      admin_mail_delete: 'Compte mail supprimé',
      admin_mail_verify: 'Compte mail : vérification de l’adresse envoyée',
      admin_caldav_add: 'Compte CalDAV ajouté',
      admin_caldav_update: 'Compte CalDAV modifié',
      admin_caldav_test: 'Compte CalDAV testé',
      admin_caldav_sync: 'Compte CalDAV resynchronisé',
      admin_caldav_delete: 'Compte CalDAV supprimé',
      admin_carddav_add: 'Compte CardDAV ajouté',
      admin_carddav_update: 'Compte CardDAV modifié',
      admin_carddav_test: 'Compte CardDAV testé',
      admin_carddav_sync: 'Compte CardDAV resynchronisé',
      admin_carddav_delete: 'Compte CardDAV supprimé',
      admin_dav_search: 'Recherche d’agenda et de contacts',
      admin_mfa_exempt: '2FA non exigée pour cette personne',
      admin_mfa_enforce: '2FA selon le réglage général',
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
