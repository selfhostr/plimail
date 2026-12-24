// The assistant's settings and the state of one run.
import { ApiError, NetworkError } from '@plimail/client';
import {
  type AiResult,
  type AiRunInput,
  type AiSettingsData,
  type AiSettingsPatch,
  ai,
} from '@plimail/contract';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import { api } from '../../app/api.ts';
import { AiRunError, runAi } from './run.ts';
import { ta } from './strings.ts';

const settingsKey = [ai.getSettings.id] as const;

export function useAiSettings() {
  return useQuery({
    queryKey: settingsKey,
    queryFn: ({ signal }) => api.call(ai.getSettings, {}, { signal }),
  });
}

export function useUpdateAiSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: z.input<typeof AiSettingsPatch>) => api.call(ai.updateSettings, { body }),
    onSuccess: (data) => qc.setQueryData(settingsKey, data),
  });
}

/** Whether the instance offers the assistant to this user: its own account, or providers for one of theirs. */
export function isAvailable(settings: AiSettingsData): boolean {
  return settings.instance !== null || settings.providers.length > 0;
}

/** The provider's label of the account in use, and whether mail stays on the operator's side. */
export function providerOf(settings: AiSettingsData | undefined) {
  if (settings?.source === 'instance') {
    const i = settings.instance;
    return i ? { label: i.label, local: i.local } : null;
  }
  const p = settings?.providers.find((x) => x.id === settings.provider);
  return p ? { label: p.label, local: p.local } : null;
}

/** `90` is `1:30`, and `3690` `1:01:30`. */
export function countdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  const two = (n: number) => String(n).padStart(2, '0');
  const minutes = Math.floor(s / 60);
  const start = minutes < 60 ? `${minutes}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}`;
  return `${start}:${two(s % 60)}`;
}

/** Whether a stored setup can run: an address, a key and a model where the provider needs them. */
export function isConfigured(settings: AiSettingsData): boolean {
  // The instance's account is offered only when it is ready.
  if (settings.source === 'instance') return settings.instance !== null;
  const p = settings.providers.find((x) => x.id === settings.provider);
  if (!p) return false;
  if (p.needsBaseUrl && !settings.baseUrl) return false;
  if (p.needsKey && !settings.hasKey) return false;
  return Boolean(settings.model ?? p.defaultModel);
}

/** The sentence the UI shows for a failed run. */
export function errorMessage(err: unknown): string {
  if (err instanceof AiRunError) {
    if (err.code === 'ai_quota' && err.retryAfter)
      return `${ta.errors.ai_quota} ${ta.errors.ai_quota_in(countdown(err.retryAfter))}`;
    if (err.code !== 'unknown') return ta.errors[err.code];
    return ta.errors.unknown;
  }
  if (err instanceof NetworkError) return ta.errors.network;
  // A file is kept a day after its last use.
  if (err instanceof ApiError && err.message.includes('File not found')) return ta.errors.file_gone;
  return ta.errors.unknown;
}

export type RunState =
  | { status: 'idle' }
  | { status: 'running'; input: AiRunInput; text: string }
  | { status: 'done'; input: AiRunInput; text: string; result: AiResult }
  | { status: 'error'; input: AiRunInput; text: string; error: unknown };

/** One run at a time: a new one, `reset` or unmounting cancels the one in flight. */
export function useAiRun() {
  const [state, setState] = useState<RunState>({ status: 'idle' });
  const current = useRef<AbortController | null>(null);
  const qc = useQueryClient();

  useEffect(() => () => current.current?.abort(), []);

  const run = useCallback(
    async (input: AiRunInput): Promise<AiResult | null> => {
      current.current?.abort();
      const ctrl = new AbortController();
      current.current = ctrl;
      setState({ status: 'running', input, text: '' });
      try {
        const result = await runAi(input, {
          signal: ctrl.signal,
          onText: (text) => {
            if (current.current === ctrl) setState({ status: 'running', input, text });
          },
        });
        if (current.current !== ctrl) return null;
        setState({ status: 'done', input, text: result.text, result });
        return result;
      } catch (error) {
        if (current.current !== ctrl || ctrl.signal.aborted) return null;
        // The settings the menu showed are out of date: the server says the assistant is off or unset.
        if (
          error instanceof AiRunError &&
          (error.code === 'ai_disabled' || error.code === 'ai_not_configured')
        ) {
          void qc.invalidateQueries({ queryKey: settingsKey });
        }
        setState((prev) => ({ status: 'error', input, text: 'text' in prev ? prev.text : '', error }));
        return null;
      }
    },
    [qc],
  );

  const stop = useCallback(() => {
    const ctrl = current.current;
    current.current = null;
    ctrl?.abort();
    setState((prev) => (prev.status === 'running' ? { status: 'idle' } : prev));
  }, []);

  const reset = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setState({ status: 'idle' });
  }, []);

  return { state, run, stop, reset };
}

const conversationsKey = [ai.listConversations.id] as const;

/** The saved conversations of the user, newest first. */
export function useConversations(enabled = true) {
  return useQuery({
    queryKey: conversationsKey,
    queryFn: ({ signal }) => api.call(ai.listConversations, {}, { signal }),
    enabled,
  });
}

export function useDeleteConversation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.call(ai.deleteConversation, { params: { id } }),
    onSettled: () => qc.invalidateQueries({ queryKey: conversationsKey }),
  });
}

export function useDeleteConversations() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.call(ai.deleteConversations, {}),
    onSettled: () => qc.invalidateQueries({ queryKey: conversationsKey }),
  });
}
