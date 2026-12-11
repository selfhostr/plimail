import type { Shape } from '../../../i18n/core.ts';
import type { scanText as fr } from './strings.ts';

export const scanText: Shape<typeof fr> = {
  label: 'Von Plimail geprüft',
  infoButton: 'Über die Prüfung der Anhänge',
  scanInfo:
    'Plimail prüft Namen und Inhalt jedes Anhangs auf Ihrem Server: getarnte Programme, falsche Dateiendungen, Makros, verschlüsselte Archive, PDFs mit JavaScript. Nichts verlässt den Server. Es ist eine automatische Prüfung, kein Virenscanner: Eine Datei ohne Warnung ist nicht unbedingt sicher.',
  verdict: {
    ok: 'Kein Risiko gefunden',
    warn: 'Vor dem Öffnen prüfen',
    danger: 'Gefährlich',
  },
  notScanned: 'Inhalt nicht geprüft: Nur der Name wurde kontrolliert.',
  advice: 'Öffnen Sie sie nur, wenn Sie diese Datei von diesem Absender erwartet haben.',
  reasons: {
    dangerousExtension: 'Ausführbare Datei',
    riskyExtension: 'Dateityp, der Code enthalten kann',
    doubleExtension: 'Doppelte Dateiendung: Der echte Typ ist versteckt',
    hiddenName: 'Irreführender Name: Unsichtbare Zeichen verändern ihn',
    typeMismatch: 'Der Inhalt passt nicht zur Dateiendung',
    executableContent: 'Als Dokument getarntes Programm',
    macros: 'Dokument mit Makros',
    encryptedArchive: 'Verschlüsseltes Archiv: Sein Inhalt konnte nicht geprüft werden',
    encryptedDocument: 'Passwortgeschütztes Dokument: Sein Inhalt konnte nicht geprüft werden',
    archiveExecutable: 'Archiv mit einem Programm',
    pdfScript: 'PDF mit JavaScript oder einer automatischen Aktion',
  },
  badge: (verdict: string, reasons: string) => (reasons ? `${verdict}: ${reasons}` : verdict),
};
