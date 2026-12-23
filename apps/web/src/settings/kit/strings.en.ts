import type { Shape } from '../../i18n/core.ts';
import type { kAgo as frAgo, k as frK } from './strings.ts';
export const k: Shape<typeof frK> = {
  cancel: 'Cancel',
  close: 'Close',
  info: 'More information',
  save: 'Save',
  add: 'Add',
  edit: 'Edit',
  remove: 'Remove',
  rename: 'Rename',
  more: (what: string) => `More actions: ${what}`,
  foldShow: (count?: number | null) => (count == null ? 'Show' : `Show (${count})`),
  foldShowLabel: (what: string, count?: number | null) =>
    count == null ? `Show: ${what}` : `Show: ${what} (${count})`,
  foldHide: 'Hide',
  foldHideLabel: (what: string) => `Hide: ${what}`,
  pending: 'One moment…',
  loading: 'Loading…',
  loadError: "Couldn't load this section. Try again in a moment.",
  saveError: "Couldn't save. Try again in a moment.",
  unavailable: 'Not available on this server yet.',
  adminGroups: { people: 'People', services: 'Services', maintenance: 'Maintenance' },
  servicesWords: 'AI assistant, model, OpenRouter, transcription, Giphy GIFs, API key',
};

export const kAgo: Shape<typeof frAgo> = {
  now: 'just now',
  minutes: (m: number) => `${m} min ago`,
  hours: (h: number) => `${h} h ago`,
  yesterday: 'yesterday',
  days: (d: number) => `${d} days ago`,
};
