import type { Shape } from '../i18n/core.ts';
import type { p as fr } from './strings.ts';

export const p: Shape<typeof fr> = {
  appName: 'Plimail',
  backToMail: 'Zurück zu den Nachrichten',
  reload: 'Neu laden',
  signOut: {
    waiting: {
      title: 'Abmeldung noch nicht abgeschlossen',
      body: 'Der Server hat nicht geantwortet: Die Sitzung ist dort noch offen. Sie wird beendet, sobald das Netzwerk wieder da ist. Diese Seite bis dahin geöffnet lassen, vor allem an einem fremden Computer.',
    },
    lost: {
      title: 'Eine Nachricht ist nicht gespeichert',
      body: 'Der Server hat sie noch nicht erhalten. Beim Abmelden geht sie jetzt verloren.',
      go: 'Trotzdem abmelden',
    },
  },
  notFound: {
    title: 'Seite nicht gefunden',
    description:
      'Diese Adresse führt ins Leere. Die Seite wurde möglicherweise verschoben, oder die Adresse ist falsch geschrieben.',
  },
  error: {
    title: 'Etwas ist schiefgelaufen',
    description:
      'Plimail ist auf einen unerwarteten Fehler gestossen. Deine Nachrichten sind nicht betroffen. Lade die Seite neu oder gehe zurück zu den Nachrichten.',
    details: 'Technische Details',
    id: 'Fehler-ID',
    kind: 'Fehlertyp',
    where: 'Ansicht',
    version: 'Version',
    noPrivate:
      'Weder der Inhalt deiner Nachrichten noch deine Adresse noch der Text der Fehlermeldung sind in diesem Bericht enthalten.',
    copy: 'Bericht kopieren',
    copied: 'Bericht kopiert.',
    copyFailed: 'Kopieren nicht möglich: Markiere den Berichtstext von Hand.',
    reportLabel: 'Bericht',
  },
  help: {
    title: 'Hilfe',
    sub: 'Tastenkürzel, Suche und kurze Antworten.',
    shortcuts: 'Tastenkürzel',
    search: 'Suchoperatoren',
    searchHint:
      'Gib sie im Suchfeld ein. Ein Minuszeichen davor schliesst aus (-from:newsletter), Anführungszeichen suchen eine Wortgruppe (from:"Jean Dupont").',
    operators: [
      { op: 'from:', text: 'Absender: Name oder Adresse enthält' },
      { op: 'to:', text: 'Empfänger (An oder Cc): Name oder Adresse enthält' },
      { op: 'subject:', text: 'Betreff enthält' },
      { op: 'has:attachment', text: 'Mit Anhang' },
      { op: 'is:unread', text: 'Ungelesen (is:read für gelesen, is:starred für markiert)' },
      { op: 'after:', text: 'Empfangen ab diesem Datum, zum Beispiel after:2026-11-01' },
      { op: 'before:', text: 'Empfangen vor diesem Datum' },
      { op: 'in:', text: 'In diesem Ordner (in:all für alle Ordner)' },
    ],
    faq: 'Häufig gestellte Fragen',
    docs: 'Dokumentation',
    docsHint: 'Die vollständige Anleitung, die Versionshinweise und der Issue-Tracker sind auf GitHub.',
    docsLink: 'Dokumentation öffnen',
    questions: [
      {
        q: 'Wie füge ich ein Konto hinzu?',
        a: 'Öffne die Einstellungen, dann Konten, dann Konto hinzufügen. Gib deine Adresse ein: Plimail errät den Server und fragt nur nach dem Passwort, wenn er ihn nicht findet.',
      },
      {
        q: 'Was ist ein App-Passwort?',
        a: 'Gmail, iCloud, Outlook und andere lehnen dein übliches Passwort für Mail-Apps ab. Erstelle in den Sicherheitseinstellungen deines Anbieters ein App-Passwort (oft nach dem Aktivieren der Zwei-Faktor-Authentifizierung) und füge es stattdessen in Plimail ein.',
      },
      {
        q: 'Warum sind Bilder blockiert?',
        a: 'Ein externes Bild kann dem Absender verraten, dass du die Nachricht geöffnet hast, und von wo aus. Plimail blockiert sie standardmässig. Über das Banner oberhalb der Nachricht kannst du sie einmalig oder für diesen Absender immer anzeigen.',
      },
      {
        q: 'Wie funktioniert der zeitgesteuerte Versand?',
        a: 'Wähle im Schreibfenster neben der Schaltfläche Senden Datum und Uhrzeit. Die Nachricht wird zur festgelegten Zeit vom Server versendet, auch wenn Plimail geschlossen ist. Bis zum Versand findest du sie im Ordner Geplant und kannst sie dort abbrechen.',
      },
      {
        q: 'Was macht die KI mit meinen Daten?',
        a: 'Nichts, solange du den Assistenten nicht unter Einstellungen, KI-Assistent aktivierst. Danach wird der Text der geöffneten Nachricht (oder des Entwurfs) nur beim Ausführen einer Aktion und nur an den von dir gewählten Anbieter gesendet. Im Hintergrund wird keine Nachricht gesendet.',
      },
    ],
  },
  about: {
    title: 'Info',
    sub: 'Plimail, ein einheitliches Webmail zum Selbst-Hosten.',
    versions: 'Versionen',
    web: 'Web-App',
    server: 'Server',
    serverSha: 'Revision',
    serverError: 'Nicht verfügbar',
    loading: 'Wird geladen…',
    license: 'Lizenz',
    licenseText:
      'Plimail steht unter der MIT-Lizenz: frei nutzbar, kopierbar und veränderbar, ohne kostenpflichtige Edition.',
    credits: 'Mitwirkende',
    creditsText:
      'Entwickelt von @laupernoe und @Theroxat, mit Hilfe von Claude. Gebaut mit React, TanStack, React Aria, Hono, PostgreSQL und der Schrift Inter.',
    source: 'Quellcode',
    sourceLink: 'github.com/selfhostr/plimail',
    news: 'Neuigkeiten',
    newsOpen: 'Neuigkeiten ansehen',
  },
  news: {
    title: 'Neuigkeiten',
    intro: (v: string) => `Plimail wurde auf Version ${v} aktualisiert.`,
    close: 'Verstanden',
    closeLabel: 'Schliessen',
  },
  menu: {
    label: 'Profilmenü',
    settings: 'Einstellungen',
    help: 'Hilfe',
    about: 'Info',
    news: 'Neuigkeiten',
    account: 'Konto',
    logout: 'Abmelden',
  },
  titles: { notFound: 'Seite nicht gefunden', error: 'Fehler' },
};
