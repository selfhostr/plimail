import type { Shape } from '../i18n/core.ts';
import type { m as fr } from './strings.ts';
export const m: Shape<typeof fr> = {
  dot: (name: string) => `Account ${name}`,
  filter: {
    label: 'Filtra per account',
    all: 'Tutti',
    unreadStale: 'ultima lettura, non aggiornata',
  },
  unread: (n: number) => `${n} non lett${n === 1 ? 'o' : 'i'}`,
  unreadUnknown: 'Numero di non letti per ora sconosciuto',
  reorder: {
    handle: (name: string) => `Sposta l'account ${name}`,
    hint: 'Trascina per riordinare, oppure Alt + freccia su o giù.',
    moved: (name: string, pos: number, total: number) => `${name} spostato in posizione ${pos} di ${total}`,
    error: "Impossibile salvare l'ordine degli account.",
  },
  goTo: (name: string) => `Vai all'account ${name}`,
  goToKeywords: 'account casella posta cambia passa',
  help: { goTo: "Vai all'account da 1 a 9", keys: ['g', '1…9'] },
  color: {
    label: 'Colore',
    option: (c: string) => `Colore ${c}`,
    names: {
      '#4f8cff': 'blu',
      '#e0634b': 'rosso',
      '#2fa66a': 'verde',
      '#b06be0': 'viola',
      '#e0a93a': 'ambra',
      '#1fa8b8': 'turchese',
      '#d8568f': 'rosa',
      '#8a919c': 'grigio',
    },
  },
  receivedOn: (name: string) => `Ricevuto su ${name}`,
};
