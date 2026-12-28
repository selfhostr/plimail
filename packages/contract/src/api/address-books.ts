// Remote CardDAV address books (V1.1, new: the old backend had no CardDAV client). The routes wire
// @plimail/carddav: accounts on a CardDAV server, their address books synced into Postgres, cards read
// and written back under an etag precondition, and recipient suggestions over the synced cards.
import { z } from 'zod';
import {
  BinaryBody,
  CreateHeaders,
  CreateRefusedBody,
  ErrorBody,
  lineText,
  multilineText,
  OkBody,
  queryInt,
} from '../common.ts';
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
  /** Why the last sync of this book failed or left cards out; null when it went through. */
  lastError: z.string().nullable(),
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

/** A postal address of a card (`ADR`); `types` lowercased (`home`, `work`, ...). */
export const RemoteAddress = z.object({
  street: z.string(),
  city: z.string(),
  region: z.string(),
  postalCode: z.string(),
  country: z.string(),
  types: z.array(z.string()),
});

/** `YYYY-MM-DD`, or `--MM-DD` when the year is not known. */
export const BIRTHDAY_RE = /^(?:\d{4}-|--)(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/**
 * The detail adds the photo as a `data:` URI (inline images of a safe type only, never a remote link), the
 * postal addresses, the birthday and the note.
 */
export const RemoteContactDetail = RemoteContact.extend({
  photo: z.string().nullable(),
  addresses: z.array(RemoteAddress),
  birthday: z.string().nullable(),
  note: z.string().nullable(),
});

const TypesInput = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9-]{1,30}$/),
  )
  .max(5);

const AddressInput = z.object({
  street: multilineText(500).optional(),
  city: lineText(200).optional(),
  region: lineText(200).optional(),
  postalCode: lineText(50).optional(),
  country: lineText(200).optional(),
  types: TypesInput.optional(),
});

const ValueInput = z.object({
  value: lineText(320).pipe(z.string().min(1)),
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
  formattedName: lineText(500).optional(),
  name: z
    .object({
      family: lineText(200).optional(),
      given: lineText(200).optional(),
      additional: lineText(200).optional(),
      prefixes: lineText(100).optional(),
      suffixes: lineText(100).optional(),
    })
    .nullable()
    .optional(),
  emails: z.array(ValueInput).max(50).optional(),
  phones: z
    .array(ValueInput.extend({ value: lineText(100).pipe(z.string().min(1)) }))
    .max(50)
    .optional(),
  organization: lineText(500).nullable().optional(),
  categories: z
    .array(lineText(100).pipe(z.string().min(1)))
    .max(50)
    .optional(),
  /** Replaces every postal address of the card. */
  addresses: z.array(AddressInput).max(20).optional(),
  /** `YYYY-MM-DD` or `--MM-DD`; null or empty clears it. */
  birthday: z
    .union([z.literal(''), z.string().regex(BIRTHDAY_RE, 'must be YYYY-MM-DD or --MM-DD')])
    .nullable()
    .optional(),
  /** Null or empty clears it. */
  note: multilineText(10_000).nullable().optional(),
  /**
   * A `data:` URI of a PNG, JPEG, GIF or WebP image, at most PHOTO_MAX_BASE64 characters of base64
   * (checked by the route, with the image's first bytes); null removes the photo.
   */
  photo: z.string().max(600_000).nullable().optional(),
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
      serverUrl: lineText(2000).optional(),
      username: lineText(500).optional(),
      password: z.string().max(1000).optional(),
      name: lineText(1000).optional(),
      /** Use this mail account's stored password (and its username when none is given) instead of a typed one. */
      mailAccountId: z.string().max(100).optional(),
      /**
       * The mail account's password typed again: needed (code `mail_password_confirm`) when the server is an SRV
       * target outside the mail domain. Checked against the stored one, never sent anywhere.
       */
      confirmPassword: z.string().max(1000).optional(),
    }),
    responses: { 200: CarddavAccount, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody, 429: ErrorBody },
    spec: anchor('addressBooks.addAccount'),
  },
  {
    id: 'addressBooks.updateAccount',
    method: 'PATCH',
    path: '/api/address-books/accounts/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({ name: lineText(1000).optional(), password: z.string().max(1000).optional() }),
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
      429: ErrorBody,
    },
    spec: anchor('addressBooks.syncAccount'),
  },
  {
    /** Signs in to the account's server and looks for its address books; nothing is saved or synced. */
    id: 'addressBooks.testAccount',
    method: 'POST',
    path: '/api/address-books/accounts/:id/test',
    auth: 'session',
    params: IdParams,
    /** Without a password, the stored one. */
    body: z.object({ password: z.string().max(1000).optional() }),
    responses: {
      200: z.object({ ok: z.boolean(), error: z.string().optional() }),
      401: ErrorBody,
      404: NotFound,
      429: ErrorBody,
    },
    spec: anchor('addressBooks.testAccount'),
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
    responses: {
      200: z.object({ contacts: z.array(RemoteContact), truncated: z.boolean() }),
      401: ErrorBody,
      404: NotFound,
    },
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
    headers: CreateHeaders,
    body: RemoteContactInput,
    responses: { 201: RemoteContactDetail, ...writeErrors, 409: CreateRefusedBody },
    spec: anchor('addressBooks.createContact'),
  },
  {
    id: 'addressBooks.updateContact',
    method: 'PUT',
    path: '/api/address-books/contacts/:id',
    auth: 'session',
    params: IdParams,
    body: RemoteContactInput.extend({ etag: z.string().nullable() }),
    responses: { 200: RemoteContactDetail, ...writeErrors },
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
    id: 'addressBooks.exportContacts',
    method: 'GET',
    path: '/api/address-books/:id/export',
    auth: 'session',
    params: IdParams,
    /** The cards of the book as one `text/vcard` document (vCard 3.0), served as an attachment: raw bytes. */
    responses: { 200: BinaryBody, 401: ErrorBody, 404: NotFound },
    spec: anchor('addressBooks.exportContacts'),
  },
  {
    id: 'addressBooks.importContacts',
    method: 'POST',
    path: '/api/address-books/:id/import',
    auth: 'session',
    params: IdParams,
    body: z.object({
      vcf: z
        .string()
        .min(1)
        .max(5 * 1024 * 1024),
    }),
    responses: {
      200: z.object({ imported: z.number().int(), skipped: z.number().int(), failed: z.number().int() }),
      400: AddressBookError,
      401: ErrorBody,
      404: NotFound,
      409: ErrorBody,
      429: ErrorBody,
      502: ErrorBody,
      503: CarddavReadOnlyBody,
    },
    spec: anchor('addressBooks.importContacts'),
  },
  {
    id: 'addressBooks.suggest',
    method: 'GET',
    path: '/api/address-books/suggest',
    auth: 'session',
    query: z.object({
      q: z.string().optional(),
      limit: queryInt(z.string()).optional(),
      exclude: z.union([z.string(), z.array(z.string())]).optional(),
    }),
    responses: { 200: z.object({ suggestions: z.array(RecipientSuggestion) }), 401: ErrorBody },
    spec: anchor('addressBooks.suggest'),
  },
]);
