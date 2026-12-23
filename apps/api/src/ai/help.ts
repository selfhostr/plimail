// How things are done in Plimail, for `plimail_help` (specs/api/ai.md#mail-tools): given on demand, one topic at a
// time, so that ordinary questions do not carry it. Only what the web app has. The names of pages and buttons are
// those the user reads: `{key}` is one of LABELS, in their language, and apps/web/src/settings/helpLabels.test.ts
// fails when one of them is renamed.

/** Names shown by the web app, in French, English, German and Italian. */
export const LABELS = {
  general: ['Général', 'General', 'Allgemein', 'Generali'],
  accounts: [
    'Comptes et identités',
    'Accounts and identities',
    'Konten und Identitäten',
    'Account e identità',
  ],
  mail: ['Courrier', 'Mail', 'Mail', 'Posta'],
  calendars: [
    'Agenda et contacts',
    'Calendar and contacts',
    'Kalender und Kontakte',
    'Calendario e contatti',
  ],
  security: ['Sécurité', 'Security and privacy', 'Sicherheit und Datenschutz', 'Sicurezza e privacy'],
  ai: ['Assistant IA', 'AI assistant', 'KI-Assistent', 'Assistente IA'],
  behaviour: ['Lecture et rédaction', 'Reading and writing', 'Lesen und Schreiben', 'Lettura e scrittura'],
  shortcuts: ['Raccourcis clavier', 'Keyboard shortcuts', 'Tastenkürzel', 'Scorciatoie da tastiera'],
  data: ['Données et confidentialité', 'Data and privacy', 'Daten und Datenschutz', 'Dati e privacy'],
  signatures: ['Signatures', 'Signatures', 'Signaturen', 'Firme'],
  labels: ['Étiquettes', 'Labels', 'Labels', 'Etichette'],
  rules: ['Règles et filtres', 'Rules and filters', 'Regeln und Filter', 'Regole e filtri'],
  autoreply: ['Répondeur', 'Auto-reply', 'Automatische Antwort', 'Risposta automatica'],
  notifications: ['Notifications', 'Notifications', 'Benachrichtigungen', 'Notifiche'],
  undo: ["Annuler l'envoi", 'Undo send', 'Senden rückgängig machen', 'Annulla invio'],
  schedule: ["Programmer l'envoi", 'Schedule send', 'Senden planen', 'Pianifica invio'],
  later: ['Plus tard…', 'Later…', 'Später…', 'Più tardi…'],
  images: ['Images distantes', 'Remote images', 'Externe Bilder', 'Immagini remote'],
  together: [
    'Garder les conversations ensemble',
    'Keep conversations together',
    'Unterhaltungen zusammenhalten',
    'Mantieni insieme le conversazioni',
  ],
  newRule: ['Nouvelle règle', 'New rule', 'Neue Regel', 'Nuova regola'],
  runNow: ['Appliquer maintenant', 'Apply now', 'Jetzt anwenden', 'Applica ora'],
  block: ['Bloquer une adresse', 'Block an address', 'Adresse blockieren', 'Blocca un indirizzo'],
  newSignature: ['Nouvelle signature', 'New signature', 'Neue Signatur', 'Nuova firma'],
  newTemplate: ['Nouveau modèle', 'New template', 'Neue Vorlage', 'Nuovo modello'],
  assignments: [
    'Par compte et par identité',
    'By account and identity',
    'Nach Konto und Identität',
    'Per account e identità',
  ],
  addAccount: ['Ajouter un compte', 'Add an account', 'Konto hinzufügen', 'Aggiungi un account'],
  addIdentity: ['Ajouter une identité', 'Add an identity', 'Identität hinzufügen', 'Aggiungi un’identità'],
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
  settings: `${SETTINGS} Pages: {general} (theme, language, density, sizes), {notifications}, {accounts}, {mail} ({behaviour}, {rules}, {autoreply}, {signatures}, {labels}), {calendars}, {security}, {ai}. A field at the top searches a setting by name.`,
  rules: `${SETTINGS} Then {mail} > {rules} > "{newRule}": a name, the account, conditions (sender, recipient, subject, text, header, attachment; all of them or at least one), then actions (move to a folder, archive, trash, forward, star, notify...). Rules run on new mail; "{runNow}" runs them on the mail already there. "{block}" is on the same page.`,
  signatures: `${SETTINGS} Then {mail} > {signatures} > "{newSignature}". Under "{assignments}", choose which signature each account and identity uses. Reply templates are on the same page ("{newTemplate}") and are inserted from the writing window.`,
  autoreply: `${SETTINGS} Then {mail} > {autoreply}: pick the account, turn it on, write the message, and give dates when the absence has an end.`,
  labels: `${SETTINGS} Then {mail} > {labels} to create, rename, colour or delete them. On a mail, the "..." menu puts them on; they are listed in the left column.`,
  accounts: `${SETTINGS} Then {accounts} > "{addAccount}". To write from another address of an account, edit that account and use "{addIdentity}". The page also has the calendars and address books of other servers.`,
  notifications: `${SETTINGS} Then {notifications}: a table of what notifies where (each account and folder, the conversations, the calendar reminders), this browser, the sounds, the unread badges, the quiet hours, the important senders, the muted conversations. One conversation is muted from the "..." menu of a mail.`,
  writing: `The writing window has "{schedule}" in the menu beside the send button. A mail just sent can be stopped for a few seconds: the time is set in Settings > {general}, "{undo}". The templates of replies are in the "..." menu of the writing window; its font and size are in Settings > {mail} > {behaviour}.`,
  reading: `"{later}" in the "..." menu of a mail puts it aside until a date. "{together}" shows the mails of a conversation as one. "{images}" says whether pictures from the internet load. Both are in Settings > {general}. What opens after a mail is archived or deleted is in Settings > {mail} > {behaviour}.`,
  shortcuts: `The key "?" lists the keyboard shortcuts. ${SETTINGS} Then {mail} > {behaviour} > {shortcuts} to change the keys. Ctrl K (Cmd K) opens the command palette, Ctrl J (Cmd J) the assistant.`,
  calendar: `The plus sign beside the list of calendars adds one. Calendars of another server (CalDAV): Settings > {accounts} > "{addCalendar}". The time zone, the first day of the week, the working hours, the default calendar and the reminders: Settings > {calendars}.`,
  security: `${SETTINGS} Then {security}: the password, "{twoFactor}", passkeys, the open sessions, the mobile apps, the screen lock, the API tokens.`,
  data: `${SETTINGS} Then {accounts} > {data}: "{exportAll}", or one export at a time (mail as .mbox, calendar as .ics, contacts as .vcf), and the import of the same files. An import never makes duplicates.`,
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
