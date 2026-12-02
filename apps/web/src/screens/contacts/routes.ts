// The `addressBooks.*` routes of PR #196 (`rox/api-carddav-tasks`), which are not in this branch's contract
// yet: the subset this screen calls, with the same ids, paths and schemas. Once #196 is merged, delete this
// file and import the routes from `@plimail/contract` and `@plimail/client`.
import { defineRoutes, ErrorBody } from '@plimail/contract';
import { z } from 'zod';

export const AddressBookError = ErrorBody.extend({ code: z.string().optional() });

export const AddressBook = z.object({
  id: z.string(),
  accountId: z.string(),
  accountName: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  readOnly: z.boolean(),
  contactCount: z.number().int(),
  lastError: z.string().nullable(),
});

export const RemoteContactValue = z.object({
  value: z.string(),
  types: z.array(z.string()),
  pref: z.boolean(),
});

export const RemoteContact = z.object({
  id: z.string(),
  bookId: z.string(),
  uid: z.string().nullable(),
  etag: z.string().nullable(),
  formattedName: z.string(),
  name: z
    .object({
      family: z.string(),
      given: z.string(),
      additional: z.string(),
      prefixes: z.string(),
      suffixes: z.string(),
    })
    .nullable(),
  emails: z.array(RemoteContactValue),
  phones: z.array(RemoteContactValue),
  organization: z.string().nullable(),
  categories: z.array(z.string()),
  hasPhoto: z.boolean(),
});

export const RemoteContactDetail = RemoteContact.extend({ photo: z.string().nullable() });

const IdParams = z.object({ id: z.string() });

export const addressBooksRoutes = defineRoutes([
  {
    id: 'addressBooks.list',
    method: 'GET',
    path: '/api/address-books',
    auth: 'session',
    responses: { 200: z.array(AddressBook), 401: ErrorBody },
    spec: 'specs/api/address-books.md#addressbookslist',
  },
  {
    id: 'addressBooks.listContacts',
    method: 'GET',
    path: '/api/address-books/:id/contacts',
    auth: 'session',
    params: IdParams,
    query: z.object({ q: z.string().optional() }),
    responses: {
      200: z.object({ contacts: z.array(RemoteContact), truncated: z.boolean() }),
      401: ErrorBody,
      404: ErrorBody,
    },
    spec: 'specs/api/address-books.md#addressbookslistcontacts',
  },
  {
    id: 'addressBooks.getContact',
    method: 'GET',
    path: '/api/address-books/contacts/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: RemoteContactDetail, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/address-books.md#addressbooksgetcontact',
  },
  {
    id: 'addressBooks.updateContact',
    method: 'PUT',
    path: '/api/address-books/contacts/:id',
    auth: 'session',
    params: IdParams,
    // The write carries the etag in the body (the precondition of #196); only the field this screen sets.
    body: z.object({ categories: z.array(z.string()).optional(), etag: z.string().nullable() }),
    responses: {
      200: RemoteContact,
      400: AddressBookError,
      401: ErrorBody,
      404: ErrorBody,
      409: AddressBookError,
      502: ErrorBody,
      503: AddressBookError,
    },
    spec: 'specs/api/address-books.md#addressbooksupdatecontact',
  },
]);

export const bookRoutes = {
  list: addressBooksRoutes[0],
  listContacts: addressBooksRoutes[1],
  getContact: addressBooksRoutes[2],
  updateContact: addressBooksRoutes[3],
};

export type AddressBookT = z.output<typeof AddressBook>;
export type Contact = z.output<typeof RemoteContact>;
export type ContactDetail = z.output<typeof RemoteContactDetail>;
