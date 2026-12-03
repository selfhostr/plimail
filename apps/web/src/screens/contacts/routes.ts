// The `addressBooks.*` routes of the contract (the CardDAV address books and their cards), by the names this
// screen uses.
import { route } from '@plimail/client';
import type {
  AddressBook,
  RemoteAddress,
  RemoteContact,
  RemoteContactDetail,
  RemoteContactInput,
} from '@plimail/contract';
import type { z } from 'zod';

export const bookRoutes = {
  list: route('addressBooks.list'),
  listContacts: route('addressBooks.listContacts'),
  getContact: route('addressBooks.getContact'),
  updateContact: route('addressBooks.updateContact'),
  createContact: route('addressBooks.createContact'),
  deleteContact: route('addressBooks.deleteContact'),
  exportContacts: route('addressBooks.exportContacts'),
  importContacts: route('addressBooks.importContacts'),
};

export type AddressBookT = z.output<typeof AddressBook>;
export type Contact = z.output<typeof RemoteContact>;
export type ContactDetail = z.output<typeof RemoteContactDetail>;
export type Address = z.output<typeof RemoteAddress>;
/** The fields of a write, all optional: what is left out is kept, a `null` photo removes it. */
export type ContactWriteT = z.input<typeof RemoteContactInput>;
