import { useQuery } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { messageByMessageId } from '../tasks/contract.ts';

/** The subject of the mail a task points at. `null` while unknown: the chip then says "Mail d'origine". */
export function useOriginMail(messageId: string | null) {
  return useQuery({
    queryKey: ['mail.messageByMessageId', { messageId }],
    enabled: messageId !== null,
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) =>
      api.call(messageByMessageId, { query: { messageId: messageId ?? '' } }, { signal }),
  });
}
