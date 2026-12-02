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

/**
 * What the card form edits beyond the list fields (the shape of PR #264, `rox/api-contacts-write`). `addresses`, `birthday` and `note`
 * come with the detail, which also carries the photo as a data URI. A server that does not send them yet
 * is read as "none".
 */
export const RemoteAddress = z.object({
  street: z.string(),
  city: z.string(),
  region: z.string(),
  postalCode: z.string(),
  country: z.string(),
  types: z.array(z.string()),
});

export const RemoteContactDetail = RemoteContact.extend({
  photo: z.string().nullable(),
  addresses: z.array(RemoteAddress).default([]),
  /** `YYYY-MM-DD`, or `--MM-DD` when the year is unknown. */
  birthday: z.string().nullable().default(null),
  note: z.string().nullable().default(null),
});

/** The fields a write sets, all optional: what is left out is kept. A `null` photo removes it. */
export const ContactWrite = z.object({
  formattedName: z.string().optional(),
  name: RemoteContact.shape.name.optional(),
  emails: z.array(RemoteContactValue).optional(),
  phones: z.array(RemoteContactValue).optional(),
  addresses: z.array(RemoteAddress).optional(),
  organization: z.string().nullable().optional(),
  birthday: z.string().nullable().optional(),
  note: z.string().nullable().optional(),
  categories: z.array(z.string()).optional(),
  photo: z.string().nullable().optional(),
});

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
    // The write carries the etag in the body (the precondition of #196).
    body: ContactWrite.extend({ etag: z.string().nullable() }),
    responses: {
      200: RemoteContactDetail,
      400: AddressBookError,
      401: ErrorBody,
      404: ErrorBody,
      409: AddressBookError,
      502: ErrorBody,
      503: AddressBookError,
    },
    spec: 'specs/api/address-books.md#addressbooksupdatecontact',
  },
  // The routes below are those of PR #264 (`rox/api-contacts-write`): not on main yet, same ids and shapes.
  {
    id: 'addressBooks.createContact',
    method: 'POST',
    path: '/api/address-books/:id/contacts',
    auth: 'session',
    params: IdParams,
    body: ContactWrite,
    responses: {
      201: RemoteContactDetail,
      400: AddressBookError,
      401: ErrorBody,
      404: ErrorBody,
      502: ErrorBody,
      503: AddressBookError,
    },
    spec: 'specs/api/address-books.md#addressbookscreatecontact',
  },
  {
    id: 'addressBooks.deleteContact',
    method: 'DELETE',
    path: '/api/address-books/contacts/:id',
    auth: 'session',
    params: IdParams,
    // The etag of the card, as the precondition of the delete (If-Match on the CardDAV side): 400 without it.
    query: z.object({ etag: z.string() }),
    responses: {
      200: z.object({ ok: z.literal(true) }),
      401: ErrorBody,
      404: ErrorBody,
      409: AddressBookError,
      502: ErrorBody,
      503: AddressBookError,
    },
    spec: 'specs/api/address-books.md#addressbooksdeletecontact',
  },
  {
    id: 'addressBooks.exportContacts',
    method: 'GET',
    path: '/api/address-books/:id/export',
    auth: 'session',
    params: IdParams,
    // The cards of the book as one `text/vcard` document (vCard 3.0), served as an attachment.
    responses: { 200: z.string(), 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/address-books.md#addressbooksexportcontacts',
  },
  {
    id: 'addressBooks.importContacts',
    method: 'POST',
    path: '/api/address-books/:id/import',
    auth: 'session',
    params: IdParams,
    // `vcf` is the text of a .vcf file (at most 5 MiB, 1000 cards); a card whose UID the book holds is skipped.
    body: z.object({ vcf: z.string().min(1) }),
    responses: {
      200: z.object({ imported: z.number().int(), skipped: z.number().int(), failed: z.number().int() }),
      400: AddressBookError,
      401: ErrorBody,
      404: ErrorBody,
      // 409: an import is already running for the user; 429: more than 5 imports in a minute.
      409: ErrorBody,
      429: ErrorBody,
      502: ErrorBody,
      503: AddressBookError,
    },
    spec: 'specs/api/address-books.md#addressbooksimportcontacts',
  },
]);

export const bookRoutes = {
  list: addressBooksRoutes[0],
  listContacts: addressBooksRoutes[1],
  getContact: addressBooksRoutes[2],
  updateContact: addressBooksRoutes[3],
  createContact: addressBooksRoutes[4],
  deleteContact: addressBooksRoutes[5],
  exportContacts: addressBooksRoutes[6],
  importContacts: addressBooksRoutes[7],
};

export type AddressBookT = z.output<typeof AddressBook>;
export type Contact = z.output<typeof RemoteContact>;
export type ContactDetail = z.output<typeof RemoteContactDetail>;
export type ContactWriteT = z.input<typeof ContactWrite>;
export type Address = z.output<typeof RemoteAddress>;
