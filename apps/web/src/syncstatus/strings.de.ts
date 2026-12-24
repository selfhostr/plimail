import { formatNumber, type Shape } from '../i18n/core.ts';
import type { ts as fr } from './strings.ts';

const n = (count: number) => formatNumber(count);

export const ts: Shape<typeof fr> = {
  title: 'Synchronisierungsstatus',
  sub: 'Was der Server über jedes Konto weiss, Ordner für Ordner. Ein Wert, den der Server kürzlich nicht gelesen hat, wird entsprechend markiert.',
  nav: 'Synchronisierungsstatus',
  paletteKeywords: 'synchronisierung status zustand idle konto fehler ordner',

  live: {
    label: 'Live-Aktualisierungen',
    on: 'Verbunden',
    down: 'Getrennt: Die Anzeige ist möglicherweise veraltet',
  },

  level: { ok: 'Synchronisiert', warn: 'Beachtung nötig', error: 'Fehler', off: 'Deaktiviert' },

  state: {
    off: 'Konto deaktiviert, nichts wird synchronisiert.',
    firstSync: 'Erste Synchronisierung läuft.',
    never: 'Nie synchronisiert.',
    stale: (age: string) => `Seit ${age} keine erfolgreiche Synchronisierung.`,
    cooldown: (time: string) => `Nächster Verbindungsversuch um ${time}.`,
    reconnecting: 'Verbindung wird wiederhergestellt.',
    stopped: 'Synchronisierung angehalten.',
    liveDown: 'Die Verbindung zu Plimail ist unterbrochen: Der Status ist möglicherweise veraltet.',
    syncedAgo: (age: string) => `Synchronisiert ${age}`,
  },

  mode: {
    label: 'Modus',
    idle: 'IDLE aktiv',
    idleHint: 'Der Server meldet sofort, wenn eine Nachricht eintrifft.',
    poll: 'Abfrage',
    pollEvery: (sec: number) => `Abfrage alle ${sec} s`,
    pollHint:
      'Der Server wird in festen Abständen abgefragt: Eine Nachricht kann etwas verspätet eintreffen.',
    unknown: 'Unbekannt',
    unknownHint: 'Der Server meldet den Verbindungsmodus noch nicht.',
    disconnected: 'Nicht verbunden',
  },

  lastSync: 'Letzte erfolgreiche Synchronisierung',
  stateLabel: 'Status',
  never: 'Nie',
  unknown: 'Unbekannt',

  ago: {
    now: 'gerade eben',
    minutes: (m: number) => `vor ${m} Min.`,
    hours: (h: number) => `vor ${h} Std.`,
    on: (day: string, time: string) => `am ${day} um ${time}`,
  },
  duration: {
    minutes: (m: number) => `${m} Min.`,
    hours: (h: number) => `${h} Std.`,
    days: (d: number) => (d === 1 ? '1 Tag' : `${d} Tagen`),
  },

  backfill: {
    label: 'Verlauf wird abgerufen',
    progress: (synced: number, total: number | null) =>
      total === null ? `${n(synced)} Nachrichten` : `${n(synced)} von ${n(total)} Nachrichten`,
    starting: 'Start…',
  },

  actions: {
    syncNow: 'Jetzt synchronisieren',
    syncing: 'Synchronisierung angefordert',
    reconnect: 'Neu verbinden',
    reconnecting: 'Verbindung wird hergestellt…',
    retry: 'Erneut versuchen',
    password: 'Passwort ändern',
    reauth: 'Beim Anbieter erneut anmelden',
    settings: 'Kontoeinstellungen öffnen',
    resyncFolder: (folder: string) => `${folder} neu synchronisieren`,
    stillFailing: 'Die Verbindung schlägt weiterhin fehl.',
    connected: 'Verbunden.',
    failed: 'Die Anfrage ist nicht durchgegangen.',
  },

  errors: {
    title: 'Letzte Fehler',
    none: 'Keine aktuellen Fehler.',
    unavailable: 'Der Fehlerverlauf wird vom Server noch nicht bereitgestellt.',
  },

  folders: {
    title: 'Ordner',
    toggle: (count: number) => `Ordner (${count})`,
    folder: 'Ordner',
    server: 'Server',
    local: 'Plimail',
    lastSync: 'Letzte Synchronisierung',
    check: 'Status',
    empty: 'Keine Ordner.',
    loadError: 'Die Ordner konnten nicht geladen werden.',
    total: (total: string, unread: string) => `${total} · ${unread} ungelesen`,
    notKnown: 'Noch nicht gelesen',
    stale: 'Alter Wert',
    staleHint:
      'Die letzte Abfrage beim Server liegt lange zurück: Diese Zahl hat sich möglicherweise geändert.',
    cached: 'im Cache',
    ok: 'Aktuell',
    mismatch: 'Abweichung, Neusynchronisierung geplant',
    mismatchHint:
      'Server und Plimail zählen nicht dieselbe Anzahl Nachrichten: Eine Neusynchronisierung ist geplant.',
    notSynced: 'Nicht synchronisiert',
    waiting: 'Konten können nicht geprüft werden',
  },

  loadError: 'Die Konten konnten nicht geladen werden.',
  noAccounts: 'Keine E-Mail-Konten.',
  focus: (name: string) => `${name}: Synchronisierungsstatus`,

  dot: (name: string, label: string) => `${name}: ${label}`,

  causes: {
    auth_failed: {
      title: 'Passwort abgelehnt',
      hint: 'Der Server lehnt Benutzername oder Passwort ab. In den Kontoeinstellungen erneut eingeben.',
    },
    oauth_reauth: {
      title: 'Autorisierung abgelaufen',
      hint: 'Der Anbieter verlangt eine erneute Anmeldung, um Plimail den Zugriff wieder zu erlauben.',
    },
    oauth_app_config: {
      title: 'Anmeldung falsch eingerichtet',
      hint: 'Der Anbieter lehnt die auf diesem Plimail-Server konfigurierte Anwendung ab. Den Administrator kontaktieren.',
    },
    ms_imap_disabled_personal: {
      title: 'IMAP bei Microsoft deaktiviert',
      hint: 'IMAP in den Outlook.com-Einstellungen aktivieren, dann das Konto neu verbinden.',
    },
    ms_imap_disabled_work: {
      title: 'IMAP von der Organisation deaktiviert',
      hint: 'Der Microsoft-365-Administrator der Organisation muss IMAP für dieses Konto erlauben.',
    },
    connection: {
      title: 'Server nicht erreichbar',
      hint: 'Plimail erreicht den IMAP-Server nicht. Es versucht es selbstständig erneut; eine sofortige Neuverbindung ist auch möglich.',
    },
  },

  reasons: {
    auth_refused: 'Der Server hat die Anmeldung abgelehnt: Prüfen Sie Benutzername und Passwort.',
    oauth_sign_in: 'Die Anmeldung beim Anbieter funktioniert nicht mehr: Melden Sie sich erneut an.',
    oauth_app: 'Der Anbieter lehnt die App selbst ab: Ein Administrator muss ihre Konfiguration korrigieren.',
    imap_disabled:
      'Der Anbieter hat die Anmeldung akzeptiert, aber der IMAP-Zugriff ist für dieses Postfach deaktiviert.',
    unreachable:
      'Der Server ist nicht erreichbar: unbekannter Host, Verbindung abgelehnt oder Netzwerk nicht erreichbar.',
    connection_lost: 'Die Verbindung zum Server wurde geschlossen oder zurückgesetzt.',
    timeout: 'Der Server hat nicht rechtzeitig geantwortet.',
    tls: 'Die sichere Verbindung ist fehlgeschlagen: TLS-Zertifikat- oder Protokollfehler.',
    server_busy: 'Der Server lehnt die Verbindung vorerst ab: zu viele Verbindungen oder ein Ratenlimit.',
    unknown: 'Die Synchronisierung ist aus einem anderen Grund fehlgeschlagen.',
  },

  notices: {
    button: 'Benachrichtigungen',
    unreadSuffix: (count: number) => `, ${count} ungelesen`,
    title: 'Benachrichtigungen',
    markAllRead: 'Alle als gelesen markieren',
    clear: 'Leeren',
    empty: 'Nichts zu melden.',
    unread: 'Ungelesen',
    accountError: (name: string, cause: string) => `${name}: ${cause}`,
    scheduledFailed: 'Geplanter Versand fehlgeschlagen',
    scheduledUncertain: 'Geplanter Versand ungewiss',
    scheduledUncertainHint: 'Der Server hat den Versand nicht bestätigt: Vor einem erneuten Versand prüfen.',
    shareMoved: (calendar: string, address: string) =>
      `Die Freigabe von „${calendar}“ für ${address} geht an eine andere Person über, die diese Adresse bestätigt hat`,
    shareAsk: (calendar: string, address: string) =>
      `Jemand anderes hat ${address} bestätigt: Für wen ist „${calendar}“?`,
    ruleFailed: (rule: string) => `Regel fehlgeschlagen: ${rule}`,
    newSignIn: 'Neue Anmeldung per QR-Code',
    security: {
      password_changed: 'Passwort geändert',
      passkey_added: 'Passkey hinzugefügt',
      totp_enabled: 'Zwei-Faktor-Authentifizierung aktiviert',
      totp_disabled: 'Zwei-Faktor-Authentifizierung deaktiviert',
      still_acting: 'Der Zugang hat sich geändert: Bitte prüfen, was noch in Ihrem Namen handelt',
    } as Record<string, string>,
    aiQuota: 'Kontingent des KI-Assistenten erreicht',
    unknown: 'Neue Benachrichtigung',
    update: (version: string) => `Plimail ${version} ist verfügbar`,
    updateHint: (current: string) => `Installierte Version: ${current}.`,
    open: 'Ansehen',
    releaseNotes: 'Versionshinweise',
    noSubject: '(kein Betreff)',
  },
};
