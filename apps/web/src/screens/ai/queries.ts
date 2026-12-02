// The assistant's settings and the state of one run.
import { NetworkError } from '@plimail/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import { api } from '../../app/api.ts';
import { type AiResult, type AiRunInput, type AiSettingsData, type AiSettingsPatch, ai } from './contract.ts';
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

/** The provider's label, and whether mail stays on the operator's side. */
export function providerOf(settings: AiSettingsData | undefined) {
  const p = settings?.providers.find((x) => x.id === settings.provider);
  return p ? { label: p.label, local: p.local } : null;
}

/** The sentence the UI shows for a failed run. */
export function errorMessage(err: unknown): string {
  if (err instanceof AiRunError) {
    if (err.code === 'ai_quota' && err.retryAfter)
      return ta.errors.ai_quota_after(Math.ceil(err.retryAfter / 60));
    if (err.code !== 'unknown') return ta.errors[err.code];
    return ta.errors.unknown;
  }
  if (err instanceof NetworkError) return ta.errors.network;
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

  useEffect(() => () => current.current?.abort(), []);

  const run = useCallback(async (input: AiRunInput): Promise<AiResult | null> => {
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
      setState((prev) => ({ status: 'error', input, text: 'text' in prev ? prev.text : '', error }));
      return null;
    }
  }, []);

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
