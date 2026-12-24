// French copy of the sync status page, the account dots and the notification centre.
import { defineStrings, formatNumber } from '../i18n/core.ts';

const n = (count: number) => formatNumber(count);

export const ts = defineStrings('syncstatus.strings.ts', {
  title: 'État de la synchronisation',
  sub: "Ce que le serveur sait de chaque compte, dossier par dossier. Une valeur que le serveur n'a pas relevée récemment est marquée comme telle.",
  nav: 'État de la synchronisation',
  paletteKeywords: 'synchro statut santé idle compte erreur dossiers',

  live: {
    label: 'Mises à jour en direct',
    on: 'Connectées',
    down: 'Coupées : ce qui est affiché peut dater',
  },

  level: { ok: 'Synchronisé', warn: 'À surveiller', error: 'En erreur', off: 'Désactivé' },

  state: {
    off: "Compte désactivé, rien n'est synchronisé.",
    firstSync: 'Première synchronisation en cours.',
    never: 'Jamais synchronisé.',
    stale: (age: string) => `Aucune synchronisation réussie depuis ${age}.`,
    cooldown: (time: string) => `Nouvel essai de connexion à ${time}.`,
    reconnecting: 'Reconnexion en cours.',
    stopped: 'Synchronisation arrêtée.',
    liveDown: "La connexion à Plimail est coupée : l'état peut dater.",
    syncedAgo: (age: string) => `Synchronisé ${age}`,
  },

  mode: {
    label: 'Mode',
    idle: 'IDLE actif',
    idleHint: "Le serveur prévient dès qu'un message arrive.",
    poll: 'Sondage',
    pollEvery: (sec: number) => `Sondage toutes les ${sec} s`,
    pollHint: 'Le serveur est interrogé à intervalle fixe : un message peut arriver avec un peu de retard.',
    unknown: 'Inconnu',
    unknownHint: 'Le serveur ne donne pas encore le mode de connexion.',
    disconnected: 'Non connecté',
  },

  lastSync: 'Dernière synchro réussie',
  stateLabel: 'État',
  never: 'Jamais',
  unknown: 'Inconnu',

  ago: {
    now: "à l'instant",
    minutes: (m: number) => `il y a ${m} min`,
    hours: (h: number) => `il y a ${h} h`,
    on: (day: string, time: string) => `le ${day} à ${time}`,
  },
  duration: {
    minutes: (m: number) => `${m} min`,
    hours: (h: number) => `${h} h`,
    days: (d: number) => (d === 1 ? '1 jour' : `${d} jours`),
  },

  backfill: {
    label: "Récupération de l'historique",
    progress: (synced: number, total: number | null) =>
      total === null ? `${n(synced)} messages` : `${n(synced)} sur ${n(total)} messages`,
    starting: 'Démarrage…',
  },

  actions: {
    syncNow: 'Synchroniser maintenant',
    syncing: 'Synchronisation demandée',
    reconnect: 'Reconnecter',
    reconnecting: 'Reconnexion…',
    retry: 'Réessayer',
    password: 'Changer le mot de passe',
    reauth: 'Se reconnecter au fournisseur',
    settings: 'Ouvrir les réglages du compte',
    resyncFolder: (folder: string) => `Resynchroniser ${folder}`,
    stillFailing: 'La connexion échoue toujours.',
    connected: 'Connecté.',
    failed: "La demande n'a pas abouti.",
  },

  errors: {
    title: 'Erreurs récentes',
    none: 'Aucune erreur récente.',
    unavailable: "L'historique des erreurs n'est pas encore fourni par le serveur.",
  },

  folders: {
    title: 'Dossiers',
    toggle: (count: number) => `Dossiers (${count})`,
    folder: 'Dossier',
    server: 'Serveur',
    local: 'Plimail',
    lastSync: 'Dernière synchro',
    check: 'État',
    empty: 'Aucun dossier.',
    loadError: 'Impossible de charger les dossiers.',
    total: (total: string, unread: string) => `${total} · ${unread} non lus`,
    notKnown: 'Pas encore relevé',
    stale: 'Relevé ancien',
    staleHint: 'Le dernier relevé du serveur date : ce nombre peut avoir changé.',
    cached: 'en cache',
    ok: 'À jour',
    mismatch: 'Écart, resynchro prévue',
    mismatchHint:
      'Le serveur et Plimail ne comptent pas le même nombre de messages : une resynchronisation est prévue.',
    notSynced: 'Non synchronisé',
    waiting: 'Comptes non vérifiables',
  },

  loadError: 'Impossible de charger les comptes.',
  noAccounts: 'Aucun compte de courrier.',
  focus: (name: string) => `${name} : état de la synchronisation`,

  dot: (name: string, label: string) => `${name} : ${label}`,

  causes: {
    auth_failed: {
      title: 'Mot de passe refusé',
      hint: "Le serveur refuse l'identifiant ou le mot de passe. Saisissez-le à nouveau dans les réglages du compte.",
    },
    oauth_reauth: {
      title: 'Autorisation expirée',
      hint: "Le fournisseur demande de vous reconnecter pour redonner l'accès à Plimail.",
    },
    oauth_app_config: {
      title: 'Connexion mal configurée',
      hint: "Le fournisseur refuse l'application configurée sur ce serveur Plimail. Contactez l'administrateur.",
    },
    ms_imap_disabled_personal: {
      title: 'IMAP désactivé chez Microsoft',
      hint: "Activez IMAP dans les réglages d'Outlook.com, puis reconnectez le compte.",
    },
    ms_imap_disabled_work: {
      title: "IMAP désactivé par l'organisation",
      hint: "L'administrateur Microsoft 365 de votre organisation doit autoriser IMAP pour ce compte.",
    },
    connection: {
      title: 'Serveur injoignable',
      hint: "Plimail n'arrive pas à joindre le serveur IMAP. Il réessaie tout seul ; vous pouvez aussi reconnecter maintenant.",
    },
  },

  /** The fixed reason of the last sync error (`sync_status.last_error_reason`), never the server's text. */
  reasons: {
    auth_refused: "Le serveur a refusé la connexion : vérifiez le nom d'utilisateur et le mot de passe.",
    oauth_sign_in: 'La connexion avec le fournisseur ne fonctionne plus : reconnectez-vous.',
    oauth_app:
      "Le fournisseur refuse l'application elle-même : un administrateur doit corriger sa configuration.",
    imap_disabled: "Le fournisseur accepte la connexion, mais l'accès IMAP est désactivé pour cette boîte.",
    unreachable: 'Le serveur est injoignable : hôte inconnu, connexion refusée ou réseau inaccessible.',
    connection_lost: 'La connexion au serveur a été fermée ou interrompue.',
    timeout: "Le serveur n'a pas répondu à temps.",
    tls: 'La connexion sécurisée a échoué : erreur de certificat ou de protocole TLS.',
    server_busy: "Le serveur refuse la connexion pour l'instant : trop de connexions ou limite de débit.",
    unknown: 'La synchronisation a échoué pour une autre raison.',
  },

  notices: {
    button: 'Notifications',
    unreadSuffix: (count: number) => `, ${count} non lue${count > 1 ? 's' : ''}`,
    title: 'Notifications',
    markAllRead: 'Tout marquer lu',
    clear: 'Vider',
    empty: 'Rien à signaler.',
    unread: 'Non lue',
    accountError: (name: string, cause: string) => `${name} : ${cause}`,
    scheduledFailed: 'Envoi programmé échoué',
    scheduledUncertain: 'Envoi programmé incertain',
    scheduledUncertainHint: "Le serveur n'a pas confirmé l'envoi : vérifiez avant de renvoyer.",
    shareMoved: (calendar: string, address: string) =>
      `Le partage de « ${calendar} » avec ${address} passe à une autre personne, qui a prouvé cette adresse`,
    shareAsk: (calendar: string, address: string) =>
      `Une autre personne a prouvé ${address} : à qui partager « ${calendar} » ?`,
    ruleFailed: (rule: string) => `Règle en échec : ${rule}`,
    newSignIn: 'Nouvelle connexion par code QR',
    security: {
      password_changed: 'Mot de passe changé',
      passkey_added: 'Clé d’accès ajoutée',
      totp_enabled: 'Double authentification activée',
      totp_disabled: 'Double authentification désactivée',
      still_acting: 'Votre accès a changé : vérifiez ce qui agit encore pour vous',
    } as Record<string, string>,
    aiQuota: "Quota de l'assistant IA atteint",
    unknown: 'Nouvelle notification',
    update: (version: string) => `Plimail ${version} est disponible`,
    updateHint: (current: string) => `Version installée : ${current}.`,
    open: 'Voir',
    releaseNotes: 'Notes de version',
    noSubject: '(sans objet)',
  },
});
