// The CardDAV accounts and address books the settings read, from the contract's `addressBooks.*` routes.
import { route } from '@plimail/client';
import type {
  AddressBook as AddressBookSchema,
  CarddavAccount as CarddavAccountSchema,
} from '@plimail/contract';
import { useQuery } from '@tanstack/react-query';
import type { z } from 'zod';
import { api } from '../../app/api.ts';

export type CarddavAccount = z.infer<typeof CarddavAccountSchema>;
export type AddressBook = z.infer<typeof AddressBookSchema>;

export function useCarddavAccounts() {
  return useQuery({
    queryKey: ['addressBooks.listAccounts'],
    queryFn: ({ signal }) => api.call(route('addressBooks.listAccounts'), {}, { signal }),
  });
}

export function useAddressBooks() {
  return useQuery({
    queryKey: ['addressBooks.list'],
    queryFn: ({ signal }) => api.call(route('addressBooks.list'), {}, { signal }),
  });
}
