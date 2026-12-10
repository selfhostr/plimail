import type { Shape } from '../i18n/core.ts';
import type { m as fr } from './strings.ts';
export const m: Shape<typeof fr> = {
  dot: (name: string) => `Account ${name}`,
  filter: {
    label: 'Filter by account',
    all: 'All',
    unreadStale: 'last reading, not up to date',
  },
  unread: (n: number) => `${n} unread`,
  unreadUnknown: 'Unread count unknown for now',
  reorder: {
    handle: (name: string) => `Move account ${name}`,
    hint: 'Drag to reorder, or Alt + up or down arrow.',
    moved: (name: string, pos: number, total: number) => `${name} moved to position ${pos} of ${total}`,
    error: "The account order couldn't be saved.",
  },
  goTo: (name: string) => `Go to account ${name}`,
  goToKeywords: 'account mailbox mail switch change',
  help: { goTo: 'Go to account 1 to 9', keys: ['g', '1…9'] },
  color: {
    label: 'Color',
    option: (c: string) => `Color ${c}`,
    names: {
      '#4f8cff': 'blue',
      '#e0634b': 'red',
      '#2fa66a': 'green',
      '#b06be0': 'purple',
      '#e0a93a': 'amber',
      '#1fa8b8': 'turquoise',
      '#d8568f': 'pink',
      '#8a919c': 'gray',
    },
  },
  receivedOn: (name: string) => `Received on ${name}`,
};
