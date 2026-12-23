import type { Shape } from '../../i18n/core.ts';
import type { t as fr } from './strings.ts';
export const t: Shape<typeof fr> = {
  title: 'Contatti',
  noAccountBefore: 'Nessuna rubrica. Aggiungine una in ',
  noAccountLink: 'Account',
  noAccountAfter: '.',
  sync: 'Sincronizza',
  syncing: 'Sincronizzazione…',
  syncLabel: (account: string) => `Sincronizza ${account}`,
  listLabel: (account: string) => `Rubriche di ${account}`,
  contacts: (n: number) => (n === 0 ? 'Nessun contatto' : n === 1 ? '1 contatto' : `${n} contatti`),
  readOnly: 'sola lettura',
  syncedAgo: (when: string) => `Ultima sincronizzazione ${when}`,
  neverSynced: 'Mai sincronizzato',
  error: 'Errore',
  syncOk: 'Sincronizzato.',
  syncFailed: (reason: string) => `Sincronizzazione non riuscita: ${reason}`,
  syncBusy: 'Una sincronizzazione è già in corso per questo account.',
  syncLimited: 'Troppe sincronizzazioni di fila. Riprova tra un attimo.',
};
