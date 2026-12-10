import type { Shape } from '../../i18n/core.ts';
import type { sg as fr } from './strings.ts';

export const sg: Shape<typeof fr> = {
  templates: 'Antwortvorlagen',
  templatesInfo:
    'Fertige Texte, die über die Schaltfläche „Vorlagen“ im Schreibfenster in eine Nachricht eingefügt werden.',
  newTemplate: 'Neue Vorlage',
  editTemplate: 'Vorlage bearbeiten',
  templatesEmpty: 'Noch keine Vorlagen.',
  templatePlaceholder: 'Danke, Termin…',
  templateContent: 'Vorlagentext',
  deleteTemplateTitle: (name: string) => `Vorlage „${name}“ löschen?`,
  deleteTemplateBody: 'Dies kann nicht rückgängig gemacht werden.',
  library: 'Bibliothek',
  listLabel: 'Signaturen',
  newSignature: 'Neue Signatur',
  empty: 'Noch keine Signaturen. Erstelle eine und verknüpfe sie mit einem Konto.',
  emptyPreview: 'Leere Signatur',
  usedBy: (n: number) => `Verwendet von ${n}`,
  unused: 'Nicht verwendet',
  menu: (name: string) => `Weitere Aktionen: ${name}`,
  rename: 'Umbenennen',
  edit: 'Bearbeiten',
  remove: 'Löschen',

  name: 'Name',
  namePlaceholder: 'Arbeit, Privat…',
  create: 'Erstellen',
  createTitle: 'Neue Signatur',
  editTitle: 'Signatur bearbeiten',
  renameTitle: 'Signatur umbenennen',
  contentLabel: 'Inhalt der Signatur',
  limit: 'Das Limit von 100 Signaturen ist erreicht.',
  lossy:
    'Diese Signatur enthält Tabellen, eingefügte Bilder oder Formatierungen, die der Editor nicht beibehalten kann. Beim Speichern gehen sie verloren. Um die Signatur unverändert zu lassen, benenne sie nur um.',

  deleteTitle: (name: string) => `„${name}“ löschen?`,
  deleteBody: (users: string[]) =>
    users.length
      ? `Sie wird von ${users.join(', ')} verwendet. Diese haben danach keine Signatur mehr. Dies kann nicht rückgängig gemacht werden.`
      : 'Kein Konto und keine Identität verwendet sie. Dies kann nicht rückgängig gemacht werden.',
  deleteConfirm: 'Löschen',

  assignments: 'Nach Konto und Identität',
  assignmentsHint: 'Eine Identität ohne Signatur verwendet die ihres Kontos.',
  none: 'Keine',
  likeAccount: 'Die des Kontos',
  accountSignature: (name: string) => `Signatur für ${name}`,
  aliasSignature: (email: string) => `Signatur für die Identität ${email}`,
  identity: 'Identität',
  addSignature: 'Signatur hinzufügen',
  addSignatureHint:
    'Wenn deaktiviert, bleibt die Signatur verknüpft, wird aber nicht mehr an Nachrichten angehängt.',
  addSignatureLabel: (name: string) => `Signatur hinzufügen, ${name}`,
  noAccounts: 'Noch keine Konten.',
  assignError: 'Die Signatur konnte nicht geändert werden. Versuche es gleich noch einmal.',
  toggleError: 'Diese Einstellung konnte nicht geändert werden. Versuche es gleich noch einmal.',

  bold: 'Fett',
  italic: 'Kursiv',
  link: 'Link',
  linkUrl: 'Link-Adresse',
  linkApply: 'Anwenden',
  linkRemove: 'Link entfernen',
  list: 'Aufzählung',
  formatting: 'Formatierung',

  image: 'Bild einfügen',
  imageUploading: 'Bild wird hochgeladen…',
  imageHint: 'PNG, JPEG, GIF oder WebP, maximal 5 MB. Du kannst ein Bild auch einfügen oder hineinziehen.',
  imageType: 'Wähle ein PNG-, JPEG-, GIF- oder WebP-Bild.',
  imageTooLarge: 'Das Bild ist zu gross. Wähle ein kleineres (maximal 1 MB nach dem Speichern).',
  imageQuota:
    'Das Limit von 50 Signaturbildern ist erreicht. Entferne einige aus deinen Signaturen, bevor du weitere hinzufügst.',
  imageRate: 'Zu viele Bilder auf einmal gesendet. Versuche es in einer Minute erneut.',
  imageUnreadable: 'Dieses Bild konnte nicht gelesen werden.',
  imageError: 'Das Bild konnte nicht hochgeladen werden. Versuche es gleich noch einmal.',
};
