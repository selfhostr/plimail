import { route } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../app/api.ts';
import { currentLanguage } from '../../i18n/core.ts';
import { calRoutes } from './localRoutes.ts';

/** The invitation carried by a mail, or null when it carries none. */
export function useMessageInvitation(messageId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['calendar.getMessageInvitation', { id: messageId }],
    queryFn: ({ signal }) =>
      api.call(calRoutes.messageInvitation, { params: { id: messageId as string } }, { signal }),
    enabled: enabled && !!messageId,
    staleTime: 10_000,
    retry: false,
  });
}

function refresh(client: ReturnType<typeof useQueryClient>) {
  void client.invalidateQueries({ queryKey: ['calendar.getMessageInvitation'] });
  void client.invalidateQueries({ queryKey: ['calendar.listInvitations'] });
  void client.invalidateQueries({ queryKey: ['calendar.listEvents'] });
}

export function useReplyInvitation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: {
      uid: string;
      recurrenceId: string | null;
      /** The mail the card is on: the answer is to what it shows. */
      messageId: string;
      status: 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';
      calendarId?: string;
      zone: string;
    }) =>
      api.call(route('calendar.replyInvitation'), {
        body: {
          uid: v.uid,
          recurrenceId: v.recurrenceId,
          messageId: v.messageId,
          status: v.status,
          ...(v.calendarId ? { calendarId: v.calendarId } : {}),
          lang: currentLanguage(),
          timezone: v.zone,
        },
      }),
    onSettled: () => refresh(client),
  });
}

export function useAddInvitation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: { uid: string; recurrenceId: string | null; messageId: string; calendarId?: string }) =>
      api.call(calRoutes.addInvitation, {
        body: {
          uid: v.uid,
          recurrenceId: v.recurrenceId,
          messageId: v.messageId,
          ...(v.calendarId ? { calendarId: v.calendarId } : {}),
        },
      }),
    onSettled: () => refresh(client),
  });
}
