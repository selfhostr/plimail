import type { Shape } from '../../i18n/core.ts';
import type { y as fr } from './strings.ts';

export const y: Shape<typeof fr> = {
  diagTitle: 'Rapporto diagnostico',
  diagInfo: 'Non contiene password, indirizzi né messaggi.',
  diagMake: 'Genera il rapporto',
  diagRefresh: 'Genera di nuovo',
  diagCopy: 'Copia il rapporto',
  diagCopied: 'Rapporto copiato.',
  diagCopyFailed: 'Il browser ha rifiutato la copia: seleziona il testo e copialo a mano.',
  version: 'Versione',
  web: 'App web',
  server: 'Server',
  loading: 'Caricamento…',
  unavailable: 'Non disponibile',
  source: 'Codice sorgente',
  docs: 'Documentazione',
  issues: 'Segnala un problema',
  open: 'Apri',
  licenses: 'Licenze',
  ownLicense: 'Plimail',
  thirdParty: 'Librerie e risorse utilizzate',
  credits: 'Scritto da @laupernoe e @Theroxat, con l’aiuto di Claude.',
  help: 'Aiuto',
};
