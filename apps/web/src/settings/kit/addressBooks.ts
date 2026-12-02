// The `addressBooks.*` routes of PR #196 (`rox/api-carddav-tasks`) that the settings call: CardDAV accounts
// and their address books. They are not in this branch's contract yet, so this is a copy with the same ids,
// paths and schemas (request bodies trimmed to what the settings send). Once #196 is merged, delete this
// file and use `route('addressBooks.…')` from `@plimail/client`.
import { defineRoutes, ErrorBody, OkBody } from '@plimail/contract';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from '../../app/api.ts';

const IdParams = z.object({ id: z.string() });

export const CarddavAccount = z.object({
  id: z.string(),
  name: z.string(),
  serverUrl: z.string(),
  username: z.string(),
  lastSyncAt: z.string().nullable(),
  lastError: z.string().nullable(),
  bookCount: z.number().int(),
  contactCount: z.number().int(),
});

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

export type CarddavAccount = z.infer<typeof CarddavAccount>;
export type AddressBook = z.infer<typeof AddressBook>;

export const addressBookRoutes = defineRoutes([
  {
    id: 'addressBooks.listAccounts',
    method: 'GET',
    path: '/api/address-books/accounts',
    auth: 'session',
    responses: { 200: z.array(CarddavAccount), 401: ErrorBody },
    spec: 'specs/api/address-books.md#addressbookslistaccounts',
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
    spec: 'specs/api/address-books.md#addressbooksaddaccount',
  },
  {
    id: 'addressBooks.updateAccount',
    method: 'PATCH',
    path: '/api/address-books/accounts/:id',
    auth: 'session',
    params: IdParams,
    body: z.object({ name: z.string().optional(), password: z.string().optional() }),
    responses: { 200: CarddavAccount, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/address-books.md#addressbooksupdateaccount',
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
      404: ErrorBody,
      409: ErrorBody,
      429: ErrorBody,
    },
    spec: 'specs/api/address-books.md#addressbookssyncaccount',
  },
  {
    id: 'addressBooks.removeAccount',
    method: 'DELETE',
    path: '/api/address-books/accounts/:id',
    auth: 'session',
    params: IdParams,
    responses: { 200: OkBody, 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/address-books.md#addressbooksremoveaccount',
  },
  {
    id: 'addressBooks.list',
    method: 'GET',
    path: '/api/address-books',
    auth: 'session',
    responses: { 200: z.array(AddressBook), 401: ErrorBody },
    spec: 'specs/api/address-books.md#addressbookslist',
  },
]);

type Id = (typeof addressBookRoutes)[number]['id'];

export function abRoute<I extends Id>(id: I): Extract<(typeof addressBookRoutes)[number], { id: I }> {
  const r = addressBookRoutes.find((x) => x.id === id);
  if (!r) throw new Error(`unknown route id: ${id}`);
  return r as Extract<(typeof addressBookRoutes)[number], { id: I }>;
}

export function useCarddavAccounts() {
  return useQuery({
    queryKey: ['addressBooks.listAccounts'],
    queryFn: ({ signal }) => api.call(abRoute('addressBooks.listAccounts'), {}, { signal }),
  });
}

export function useAddressBooks() {
  return useQuery({
    queryKey: ['addressBooks.list'],
    queryFn: ({ signal }) => api.call(abRoute('addressBooks.list'), {}, { signal }),
  });
}
