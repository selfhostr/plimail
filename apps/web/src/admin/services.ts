// The reads and writes of « Services et clés » that are not the assistant's account (queries.ts): the
// transcription, the GIF key, the models a service offers, and the two tests.
import { route } from '@plimail/client';
import { type AiModelKind, ai, type ChatTranscriptionPatch } from '@plimail/contract';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../app/api.ts';

const gifsKey = ['chatAdmin.getGifs'] as const;
const linkPreviewsKey = ['chatAdmin.getLinkPreviews'] as const;
const filesKey = ['chatAdmin.getFiles'] as const;
const transcriptionKey = ['chatAdmin.getTranscription'] as const;

/** The GIF button and the text of the voice notes follow `chat.me`. */
const refreshChat = (qc: QueryClient) =>
  void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('chat.') });

/** The models the service in force offers with their prices, none for a service that does not publish them. */
export function useAiModels(kind: AiModelKind, address: string | null | undefined) {
  return useQuery({
    queryKey: [ai.listModels.id, { kind, address }],
    queryFn: ({ signal }) => api.call(ai.listModels, { query: { kind } }, { signal }),
    enabled: address !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    // The list is a help: without it the name is typed.
    retry: false,
  });
}

export const useTestAssistant = () => useMutation({ mutationFn: () => api.call(ai.testInstance, {}) });

export const useTestTranscription = () =>
  useMutation({ mutationFn: () => api.call(route('chatAdmin.testTranscription'), {}) });

export function useTranscription() {
  return useQuery({
    queryKey: transcriptionKey,
    queryFn: ({ signal }) => api.call(route('chatAdmin.getTranscription'), {}, { signal }),
  });
}

export function useUpdateTranscription() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ChatTranscriptionPatch) => api.call(route('chatAdmin.updateTranscription'), { body }),
    onSuccess: (data) => {
      qc.setQueryData(transcriptionKey, data);
      refreshChat(qc);
    },
  });
}

/** Whether the server reads the pages linked in the chat to show their cards. */
export function useLinkPreviews() {
  return useQuery({
    queryKey: linkPreviewsKey,
    queryFn: ({ signal }) => api.call(route('chatAdmin.getLinkPreviews'), {}, { signal }),
  });
}

export function useSetLinkPreviews() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => api.call(route('chatAdmin.setLinkPreviews'), { body: { enabled } }),
    onSuccess: (data) => {
      qc.setQueryData(linkPreviewsKey, data);
      refreshChat(qc);
    },
  });
}

/** The gigabytes of files each organisation may keep in the chat. */
export function useFileSpace() {
  return useQuery({
    queryKey: filesKey,
    queryFn: ({ signal }) => api.call(route('chatAdmin.getFiles'), {}, { signal }),
  });
}

export function useSetFileSpace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (limitGb: number) => api.call(route('chatAdmin.setFiles'), { body: { limitGb } }),
    onSuccess: (data) => qc.setQueryData(filesKey, data),
  });
}

/** Where the Giphy key in force comes from; the key itself is never sent. */
export function useGifKey() {
  return useQuery({
    queryKey: gifsKey,
    queryFn: ({ signal }) => api.call(route('chatAdmin.getGifs'), {}, { signal }),
  });
}

export function useSaveGifKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (apiKey: string | null) =>
      apiKey === null
        ? api.call(route('chatAdmin.deleteGifKey'), {})
        : api.call(route('chatAdmin.setGifKey'), { body: { apiKey } }),
    onSuccess: (data) => {
      qc.setQueryData(gifsKey, data);
      refreshChat(qc);
    },
  });
}
