import type { Shape } from '../../../i18n/core.ts';
import type { lb as fr } from './strings.ts';

export const lb: Shape<typeof fr> = {
  menu: 'Labels',
  newLabel: 'New label…',
  bulk: 'Labels of the selection',
  partial: (some: number, all: number) => `${some} of ${all}`,
  chips: 'Labels',
  more: (n: number) => `+${n}`,
  done: {
    added: (name: string) => `Label “${name}” added.`,
    removed: (name: string) => `Label “${name}” removed.`,
    many: 'Labels updated.',
  },
  errors: {
    apply: "The label couldn't be applied.",
    applySome: (n: number) =>
      n === 1 ? "1 email couldn't be labelled." : `${n} emails couldn't be labelled.`,
    network: 'No connection: the label was not applied.',
    create: "The label couldn't be created.",
    exists: 'A label with this name already exists.',
    limit: 'You have reached the limit of 100 labels.',
    unsupported: (n: number) =>
      n === 1
        ? "This email's server doesn't accept labels in this folder: nothing was set."
        : `The server doesn't accept labels in the folder of ${n} emails: nothing was set there.`,
  },
  settings: {
    intro:
      'A label goes on any email, from any account. It is kept on the IMAP server, where your other apps find it too.',
    group: 'Your labels',
    new: 'New label',
    empty: 'No labels yet.',
    list: 'List of labels',
    menu: (name: string) => `Actions for the label ${name}`,
    edit: 'Rename or change the colour',
    remove: 'Delete',
    createTitle: 'New label',
    editTitle: 'Edit label',
    name: 'Name',
    namePlaceholder: 'Invoices, Travel, To review…',
    color: 'Colour',
    colorOption: (hex: string) => `Colour ${hex}`,
    create: 'Create',
    deleteTitle: (name: string) => `Delete the label “${name}”?`,
    deleteBody:
      'It disappears from all your emails in Plimail. On the server, the invisible mark stays on emails already labelled: it no longer shows anywhere.',
    deleteConfirm: 'Delete',
    note: "Labels are stored as IMAP keywords. In a folder whose server doesn't accept them (it doesn't announce them in PERMANENTFLAGS), the label is refused and Plimail says so.",
  },
};
