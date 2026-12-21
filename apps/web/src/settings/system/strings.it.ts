import type { Shape } from '../../i18n/core.ts';
import type { y as fr } from './strings.ts';

export const y: Shape<typeof fr> = {
  diagTitle: 'Rapporto diagnostico',
  diagInfo:
    'Versioni, stato del server e della sincronizzazione di ogni account, errori recenti. Gli account compaiono come codice: non include password, token, indirizzi, nomi di account, server né messaggi.',
  diagMake: 'Genera il rapporto',
  diagRefresh: 'Genera di nuovo',
  diagCopy: 'Copia il rapporto',
  diagCopied: 'Rapporto copiato.',
  diagCopyFailed: 'Il browser ha rifiutato la copia: seleziona il testo e copialo a mano.',
  versions: 'Versioni',
  web: 'App web',
  server: 'Server',
  revision: 'Revisione',
  loading: 'Caricamento…',
  unavailable: 'Non disponibile',
  links: 'Link',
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
