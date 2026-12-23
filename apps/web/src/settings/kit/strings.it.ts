import type { Shape } from '../../i18n/core.ts';
import type { kAgo as frAgo, k as frK } from './strings.ts';
export const k: Shape<typeof frK> = {
  cancel: 'Annulla',
  close: 'Chiudi',
  info: 'Maggiori informazioni',
  save: 'Salva',
  add: 'Aggiungi',
  edit: 'Modifica',
  remove: 'Rimuovi',
  rename: 'Rinomina',
  more: (what: string) => `Altre azioni: ${what}`,
  foldShow: (count?: number | null) => (count == null ? 'Mostra' : `Mostra (${count})`),
  foldShowLabel: (what: string, count?: number | null) =>
    count == null ? `Mostra: ${what}` : `Mostra: ${what} (${count})`,
  foldHide: 'Nascondi',
  foldHideLabel: (what: string) => `Nascondi: ${what}`,
  pending: 'Un momento…',
  loading: 'Caricamento…',
  loadError: 'Impossibile caricare questa sezione. Riprova tra un attimo.',
  saveError: 'Impossibile salvare. Riprova tra un attimo.',
  unavailable: 'Non ancora disponibile su questo server.',
  adminGroups: { people: 'Persone', services: 'Servizi', maintenance: 'Manutenzione' },
  servicesWords: 'Assistente IA, modello, OpenRouter, trascrizione, GIF Giphy, chiave API',
};

export const kAgo: Shape<typeof frAgo> = {
  now: 'adesso',
  minutes: (m: number) => `${m} min fa`,
  hours: (h: number) => `${h} h fa`,
  yesterday: 'ieri',
  days: (d: number) => `${d} giorni fa`,
};
