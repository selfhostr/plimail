// Remote CardDAV address books (V1.1, new: the old backend had no CardDAV client). The routes wire
// @plimail/carddav: accounts on a CardDAV server, their address books synced into Postgres, cards read
// and written back under an etag precondition, and recipient suggestions over the synced cards.
import { z } from 'zod';
import { ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/address-books.md';
const anchor = (id: string) => `${SPEC}#${id.toLowerCase().replace(/\./g, '')}`;

const Uuid = z.string();
const IdParams = z.object({ id: z.string() });

/** An error the front tells apart by `code` (`conflict`, `carddav_read_only`, `read_only_book`, ...). */
export const AddressBookError = ErrorBody.extend({ code: z.string().optional() });
export const CarddavReadOnlyBody = ErrorBody.extend({ code: z.literal('carddav_read_only') });

export const CarddavAccount = z.object({
  id: Uuid,
  name: z.string(),
  serverUrl: z.string(),
  username: z.string(),
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
  bookCount: z.number().int(),
  contactCount: z.number().int(),
});

export const AddressBook = z.object({
  id: Uuid,
  accountId: Uuid,
  accountName: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  readOnly: z.boolean(),
  contactCount: z.number().int(),
});

/** An email address or phone number of a card; `types` lowercased (`work`, `home`, `cell`, ...). */
export const RemoteContactValue = z.object({
  value: z.string(),
  types: z.array(z.string()),
  pref: z.boolean(),
});

export const RemoteContactName = z.object({
  family: z.string(),
  given: z.string(),
  additional: z.string(),
  prefixes: z.string(),
  suffixes: z.string(),
});

export const RemoteContact = z.object({
  id: Uuid,
  bookId: Uuid,
  uid: z.string().nullable(),
  etag: z.string().nullable(),
  formattedName: z.string(),
  name: RemoteContactName.nullable(),
  emails: z.array(RemoteContactValue),
  phones: z.array(RemoteContactValue),
  organization: z.string().nullable(),
  categories: z.array(z.string()),
  hasPhoto: z.boolean(),
});

/** The detail adds the photo as a `data:` URI (inline images of a safe type only, never a remote link). */
export const RemoteContactDetail = RemoteContact.extend({ photo: z.string().nullable() });

const ValueInput = z.object({
  value: z.string().trim().min(1).max(320),
  types: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9-]{1,30}$/),
    )
    .max(5)
    .optional(),
  pref: z.boolean().optional(),
});

/**
 * The fields a write sets. On an update, a field left out keeps the card's value; everything the model does
 * not read (birthday, addresses, photo, other clients' properties) is written back unchanged.
 */
export const RemoteContactInput = z.object({
  formattedName: z.string().trim().max(500).optional(),
  name: z
    .object({
      family: z.string().trim().max(200).optional(),
      given: z.string().trim().max(200).optional(),
      additional: z.string().trim().max(200).optional(),
      prefixes: z.string().trim().max(100).optional(),
      suffixes: z.string().trim().max(100).optional(),
    })
    .nullable()
    .optional(),
  emails: z.array(ValueInput).max(50).optional(),
  phones: z
    .array(ValueInput.extend({ value: z.string().trim().min(1).max(100) }))
    .max(50)
    .optional(),
  organization: z.string().trim().max(500).nullable().optional(),
  categories: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
});

export const RecipientSuggestion = z.object({
  name: z.string(),
  email: z.string(),
  uid: z.string().nullable(),
});

const NotFound = ErrorBody;
const writeErrors = {
  400: AddressBookError,
  401: ErrorBody,
  404: NotFound,
  409: AddressBookError,
  502: ErrorBody,
  503: CarddavReadOnlyBody,
} as const;

export const addressBooksRoutes = defineRoutes([
  {
    id: 'addressBooks.listAccounts',
    method: 'GET',
    path: '/api/address-books/accounts',
    auth: 'session',
    responses: { 200: z.array(CarddavAccount), 401: ErrorBody },
    spec: anchor('addressBooks.listAccounts'),
  },
  {
    id: 'addressBooks.addAccount',
    method: 'POST',
    path: '/api/address-books/accounts',
    auth: 'session',
    body: z.object({
      serverUrl: z.string().optional(),
      username: z.string().optional(),
      password: z.string().optional(),
      name: z.string().optional(),
    }),
    responses: { 200: CarddavAccount, 400: ErrorBody, 401: ErrorBody },
    spec: anchor('addressBooks.addAccount'),
  },
  {
    id: 'addressBooks.updateAccount',
    method: 'PATCH',
    path: '/api/address-books/accounts/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({ name: z.string().optional(), password: z.string().optional() }),
    responses: { 200: CarddavAccount, 400: ErrorBody, 401: ErrorBody, 404: NotFound },
    spec: anchor('addressBooks.updateAccount'),
  },
  {
    id: 'addressBooks.syncAccount',
    method: 'POST',
    path: '/api/address-books/accounts/:id/sync',
    auth: 'session',
    params: IdParams,
    responses: {
      200: z.object({ ok: z.boolean(), error: z.string().optional(), account: CarddavAccount }),
      401: ErrorBody,
      404: NotFound,
      409: ErrorBody,
    },
    spec: anchor('addressBooks.syncAccount'),
  },
  {
    id: 'addressBooks.removeAccount',
    method: 'DELETE',
    path: '/api/address-books/accounts/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 401: ErrorBody, 404: NotFound },
    spec: anchor('addressBooks.removeAccount'),
  },
  {
    id: 'addressBooks.list',
    method: 'GET',
    path: '/api/address-books',
    auth: 'session',
    responses: { 200: z.array(AddressBook), 401: ErrorBody },
    spec: anchor('addressBooks.list'),
  },
  {
    id: 'addressBooks.listContacts',
    method: 'GET',
    path: '/api/address-books/:id/contacts',
    auth: 'session',
    params: IdParams,
    query: z.object({ q: z.string().optional() }),
    responses: { 200: z.object({ contacts: z.array(RemoteContact) }), 401: ErrorBody, 404: NotFound },
    spec: anchor('addressBooks.listContacts'),
  },
  {
    id: 'addressBooks.getContact',
    method: 'GET',
    path: '/api/address-books/contacts/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: RemoteContactDetail, 401: ErrorBody, 404: NotFound },
    spec: anchor('addressBooks.getContact'),
  },
  {
    id: 'addressBooks.createContact',
    method: 'POST',
    path: '/api/address-books/:id/contacts',
    auth: 'session',
    params: IdParams,
    body: RemoteContactInput,
    responses: { 201: RemoteContact, ...writeErrors },
    spec: anchor('addressBooks.createContact'),
  },
  {
    id: 'addressBooks.updateContact',
    method: 'PUT',
    path: '/api/address-books/contacts/:id',
    auth: 'session',
    params: IdParams,
    body: RemoteContactInput.extend({ etag: z.string().nullable() }),
    responses: { 200: RemoteContact, ...writeErrors },
    spec: anchor('addressBooks.updateContact'),
  },
  {
    id: 'addressBooks.deleteContact',
    method: 'DELETE',
    path: '/api/address-books/contacts/:id',
    auth: 'session',
    params: IdParams,
    query: z.object({ etag: z.string() }),
    responses: { 200: OkBody, ...writeErrors },
    spec: anchor('addressBooks.deleteContact'),
  },
  {
    id: 'addressBooks.suggest',
    method: 'GET',
    path: '/api/address-books/suggest',
    auth: 'session',
    query: z.object({
      q: z.string().optional(),
      limit: z.string().optional(),
      exclude: z.union([z.string(), z.array(z.string())]).optional(),
    }),
    responses: { 200: z.object({ suggestions: z.array(RecipientSuggestion) }), 401: ErrorBody },
    spec: anchor('addressBooks.suggest'),
  },
]);
