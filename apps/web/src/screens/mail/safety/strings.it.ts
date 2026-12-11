import type { Shape } from '../../../i18n/core.ts';
import type { scanText as fr } from './strings.ts';

export const scanText: Shape<typeof fr> = {
  label: 'Analizzato da Plimail',
  infoButton: "Informazioni sull'analisi degli allegati",
  scanInfo:
    "Plimail controlla il nome e il contenuto di ogni allegato sul tuo server: programmi camuffati, false estensioni, macro, archivi cifrati, PDF con JavaScript. Nulla lascia il server. È un'analisi automatica, non un antivirus: un file senza avvisi non è per forza sicuro.",
  verdict: {
    ok: 'Nessun rischio trovato',
    warn: 'Da verificare',
    danger: 'Pericoloso',
  },
  notScanned: 'Contenuto non analizzato: è stato controllato solo il nome.',
  advice: 'Aprilo solo se aspettavi questo file da questo mittente.',
  reasons: {
    dangerousExtension: 'File eseguibile',
    riskyExtension: 'Tipo di file che può contenere codice',
    doubleExtension: 'Doppia estensione: il vero tipo è nascosto',
    hiddenName: 'Nome ingannevole: caratteri invisibili ne cambiano il senso',
    typeMismatch: "Il contenuto non corrisponde all'estensione",
    executableContent: 'Programma camuffato da documento',
    macros: 'Documento con macro',
    encryptedArchive: 'Archivio cifrato: il suo contenuto non è stato analizzato',
    encryptedDocument: 'Documento protetto da password: il suo contenuto non è stato analizzato',
    archiveExecutable: 'Archivio che contiene un programma',
    pdfScript: "PDF con JavaScript o un'azione automatica",
  },
  badge: (verdict: string, reasons: string) => (reasons ? `${verdict}: ${reasons}` : verdict),
};
