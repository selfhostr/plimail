import { formatDate, type Shape } from '../../i18n/core.ts';
import type { a as fr } from './strings.ts';
export const a: Shape<typeof fr> = {
  update: 'Aggiornamenti',
  check: 'Verifica',
  checking: 'Verifica in corso…',
  upToDate: 'Aggiornato',
  checkedAt: (at: Date) =>
    `Verificato alle ${formatDate(at, { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`,
  available: (v: string) => `Versione ${v} disponibile`,
  disabled: 'Verifica disattivata dall’amministratore',
  unknownLatest: 'Ultima versione sconosciuta',
  release: 'Vedi la release',
  updateError: 'Impossibile verificare gli aggiornamenti.',
  syncAll: 'Controlla la nuova posta',
  syncAllAction: 'Controlla',
  syncFolders: 'Aggiorna l’elenco delle cartelle',
  syncFoldersAction: 'Aggiorna',
  started: 'Avviata',
  indexTitle: 'Ripara la ricerca',
  indexEmpty: 'Nessun account di posta.',
  indexAccount: 'Account da riparare',
  rebuild: 'Ripara',
  rebuildLabel: (name: string) => `Ripara la ricerca di ${name}`,
  confirmTitle: 'Riparare la ricerca?',
  confirmBody: (name: string) =>
    `Plimail rilegge tutte le mail di ${name}. Può richiedere molto tempo. Le tue mail non cambiano.`,
  confirm: 'Ripara',
  rebuildStarted: 'Riparazione avviata',
  alreadyRunning: 'Già in corso',
  failed: 'Impossibile avviare la riparazione. Riprova tra poco.',
  actionError: 'Impossibile avviare la sincronizzazione. Riprova tra un momento.',
};
