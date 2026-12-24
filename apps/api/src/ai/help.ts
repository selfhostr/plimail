// How things are done in Plimail, for `plimail_help` (specs/api/ai.md#mail-tools): given on demand, one topic at a
// time, so that ordinary questions do not carry it. Only what the web app has. The names of pages and buttons are
// those the user reads: `{key}` is one of LABELS, in their language, and apps/web/src/settings/helpLabels.test.ts
// fails when one of them is renamed.

/** Names shown by the web app, in French, English, German and Italian. */
export const LABELS = {
  general: ['Général', 'General', 'Allgemein', 'Generali'],
  accounts: ['Comptes', 'Accounts', 'Konten', 'Account'],
  mail: ['Courrier', 'Mail', 'Mail', 'Posta'],
  calendars: [
    'Agenda et contacts',
    'Calendar and contacts',
    'Kalender und Kontakte',
    'Calendario e contatti',
  ],
  security: ['Sécurité et données', 'Security and data', 'Sicherheit und Daten', 'Sicurezza e dati'],
  help: ['Aide et à propos', 'Help and about', 'Hilfe und Info', 'Aiuto e informazioni'],
  ai: ['Assistant IA', 'AI assistant', 'KI-Assistent', 'Assistente IA'],
  reading: ['Lecture', 'Reading', 'Lesen', 'Lettura'],
  composing: ['Écriture', 'Writing', 'Schreiben', 'Scrittura'],
  list: ['Liste des mails', 'Mail list', 'E-Mail-Liste', 'Elenco dei messaggi'],
  sorting: [
    'Tri et réponse automatiques',
    'Automatic sorting and reply',
    'Automatisch sortieren und antworten',
    'Smistamento e risposta automatici',
  ],
  blocked: ['Adresses bloquées', 'Blocked addresses', 'Blockierte Adressen', 'Indirizzi bloccati'],
  templates: ['Modèles de réponse', 'Reply templates', 'Antwortvorlagen', 'Modelli di risposta'],
  manage: ['Gérer', 'Manage', 'Verwalten', 'Gestisci'],
  shortcuts: ['Raccourcis clavier', 'Keyboard shortcuts', 'Tastenkürzel', 'Scorciatoie da tastiera'],
  data: ['Mes données', 'My data', 'Meine Daten', 'I miei dati'],
  signatures: ['Signatures', 'Signatures', 'Signaturen', 'Firme'],
  labels: ['Étiquettes', 'Labels', 'Labels', 'Etichette'],
  rules: ['Règles', 'Rules', 'Regeln', 'Regole'],
  autoreply: ['Réponse automatique', 'Automatic reply', 'Automatische Antwort', 'Risposta automatica'],
  advanced: ['Avancé', 'Advanced', 'Erweitert', 'Avanzate'],
  notifications: ['Notifications', 'Notifications', 'Benachrichtigungen', 'Notifiche'],
  undo: [
    'Délai pour annuler un envoi',
    'Time to undo a send',
    'Zeit zum Zurückholen einer Nachricht',
    'Tempo per annullare un invio',
  ],
  schedule: ["Programmer l'envoi", 'Schedule send', 'Senden planen', 'Pianifica invio'],
  later: ['Plus tard…', 'Later…', 'Später…', 'Più tardi…'],
  images: ['Afficher les images', 'Show images', 'Bilder anzeigen', 'Mostra le immagini'],
  together: [
    'Regrouper les mails par conversation',
    'Group mail by conversation',
    'E-Mails nach Unterhaltung gruppieren',
    'Raggruppa i messaggi per conversazione',
  ],
  newRule: ['Nouvelle règle', 'New rule', 'Neue Regel', 'Nuova regola'],
  runNow: ['Appliquer maintenant', 'Apply now', 'Jetzt anwenden', 'Applica ora'],
  block: ['Bloquer une adresse', 'Block an address', 'Adresse blockieren', 'Blocca un indirizzo'],
  newSignature: ['Nouvelle signature', 'New signature', 'Neue Signatur', 'Nuova firma'],
  newTemplate: ['Nouveau modèle', 'New template', 'Neue Vorlage', 'Nuovo modello'],
  addAccount: ['Ajouter un compte', 'Add an account', 'Konto hinzufügen', 'Aggiungi un account'],
  addIdentity: ['Ajouter une adresse', 'Add an address', 'Adresse hinzufügen', 'Aggiungi un indirizzo'],
  addCalendar: ['Ajouter un agenda', 'Add a calendar', 'Kalender hinzufügen', 'Aggiungi un calendario'],
  exportAll: ['Tout exporter', 'Export everything', 'Alles exportieren', 'Esporta tutto'],
  twoFactor: [
    'Activer la double authentification',
    'Turn on two-factor authentication',
    'Zwei-Faktor-Authentifizierung aktivieren',
    'Attiva l’autenticazione a due fattori',
  ],
} as const satisfies Record<string, readonly [string, string, string, string]>;

const COLUMNS = ['fr', 'en', 'de', 'it'];

const SETTINGS = 'Settings open from the avatar at the bottom left.';

const HELP = {
  settings: `${SETTINGS} Pages: {general} (theme, text size, spacing, language, keyboard shortcuts, the name and photo shown in the chat), {accounts}, {mail} ({list}, {reading}, {composing}, {signatures}, {labels}, {sorting}), {calendars}, {notifications}, {ai}, {security}, {help}. A field at the top searches a setting by name.`,
  rules: `${SETTINGS} Then {mail} > {sorting} > {rules}, "{manage}", "{newRule}": a name, the account, conditions (sender, recipient, subject, text, header, attachment; all of them or at least one), then actions (move to a folder, archive, trash, forward, star, notify...). Rules run on new mail; "{runNow}" runs them on the mail already there. "{block}" is just under, in {blocked}.`,
  signatures: `${SETTINGS} Then {mail} > {signatures} > "{newSignature}". The lines under the signatures choose which one each account and identity uses. Reply templates are in {composing} > {templates}, "{manage}" ("{newTemplate}") and are inserted from the writing window.`,
  autoreply: `${SETTINGS} Then {mail} > {sorting} > {autoreply}: turn it on, pick the account, write the message, and give dates when the absence has an end.`,
  labels: `${SETTINGS} Then {mail} > {labels} to create, rename, colour or delete them. On a mail, the "..." menu puts them on; they are listed in the left column.`,
  accounts: `${SETTINGS} Then {accounts} > "{addAccount}". To write from another address of an account, edit that account and use "{addIdentity}". The page also has the calendars and address books of other servers.`,
  notifications: `${SETTINGS} Then {notifications}: a table of what notifies where (each account and folder, the conversations, the calendar reminders), this browser, the sounds, the unread badges, the quiet hours, the senders who always notify, the muted conversations. One conversation is muted from the "..." menu of a mail.`,
  writing: `The writing window has "{schedule}" in the menu beside the send button. A mail just sent can be stopped for a few seconds: the time is set in Settings > {mail} > {composing}, "{undo}". The templates of replies are in the "..." menu of the writing window; its font and size are in the same place.`,
  reading: `"{later}" in the "..." menu of a mail puts it aside until a date. "{together}" shows the mails of a conversation as one. "{images}" says whether pictures from the internet load. The first is in Settings > {mail} > {list}, with what opens after a mail is archived or deleted; the second in {reading}.`,
  shortcuts: `The key "?" lists the keyboard shortcuts. ${SETTINGS} Then {general} > {shortcuts} to turn them off or change the keys. Ctrl K (Cmd K) opens the command palette, Ctrl J (Cmd J) the assistant.`,
  calendar: `The plus sign beside the list of calendars adds one. Calendars of another server (CalDAV): Settings > {accounts} > "{addCalendar}". The time zone, the first day of the week, the working hours, the calendar and the reminder of new events: Settings > {calendars}. Whether the reminders notify: Settings > {notifications}.`,
  security: `${SETTINGS} Then {security}: the password, "{twoFactor}", passkeys, the connected devices (browsers and phones), the screen lock; under "{advanced}", the API tokens and the PGP keys.`,
  data: `${SETTINGS} Then {security} > {data}: "{exportAll}", or one export at a time (mail as .mbox, calendar as .ics, contacts as .vcf), and the import of the same files. An import never makes duplicates.`,
  assistant: `${SETTINGS} Then {ai} to turn the assistant on or off and to choose the language it translates to. The model is chosen by the administrator of the server, unless they let users bring their own account. The assistant reads what is shown above its text field, the files given with the paper clip, and what it looks up in the mail, the calendar and the contacts. It does not read the team chat, and it sends, adds or deletes nothing itself: the user presses the button.`,
} as const;

export type HelpTopic = keyof typeof HELP;
export const HELP_TOPICS = Object.keys(HELP) as HelpTopic[];
export const isHelpTopic = (v: string): v is HelpTopic => Object.hasOwn(HELP, v);

/** One topic, with the names of the pages and buttons as this user reads them (English for the other languages). */
export function helpOn(topic: HelpTopic, language: string | null = null): string {
  const at = COLUMNS.indexOf((language ?? '').slice(0, 2).toLowerCase());
  return HELP[topic].replace(
    /\{(\w+)\}/g,
    (all, key: string) => LABELS[key as keyof typeof LABELS]?.[at === -1 ? 1 : at] ?? all,
  );
}
