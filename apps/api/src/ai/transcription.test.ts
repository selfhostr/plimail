import { describe, expect, it } from 'vitest';
import { aiConfigFromEnv } from './config.ts';
import { sealAiKey } from './key.ts';
import { defaultModelFor, resolveTranscription, type TranscriptionState } from './transcription.ts';

const quiet = { error: () => {} };
const KEY = '0'.repeat(64);
const none: TranscriptionState = { stored: { baseUrl: null, model: null }, apiKey: null };
const OR = 'https://openrouter.ai/api/v1';
const sealed = (baseUrl: string) =>
  sealAiKey({ userId: 'instance', provider: 'openai-compatible', baseUrl }, 'sk-test', KEY);
const inst = { stored: null, apiKey: null };
const instKey = (env: Record<string, string>) =>
  env.AI_OPENAI_COMPATIBLE_URL ? sealed(env.AI_OPENAI_COMPATIBLE_URL) : null;
const modelOf = (env: Record<string, string>, own = none) =>
  resolveTranscription(aiConfigFromEnv(env), own, { stored: null, apiKey: instKey(env) }, KEY, quiet)?.target
    .model;

describe('the default transcription model', () => {
  const openrouter = {
    AI_PROVIDERS: 'openai-compatible',
    AI_OPENAI_COMPATIBLE_URL: 'https://openrouter.ai/api/v1',
  };

  it('is an OpenRouter id on openrouter.ai, whisper-1 elsewhere', () => {
    expect(modelOf(openrouter)).toBe('mistralai/voxtral-mini-transcribe-3-0');
    expect(
      modelOf({ AI_PROVIDERS: 'openai-compatible', AI_OPENAI_COMPATIBLE_URL: 'https://api.openai.com/v1' }),
    ).toBe('whisper-1');
    expect(modelOf({ AI_TRANSCRIPTION_URL: 'https://openrouter.ai/api/v1' })).toBe(
      'mistralai/voxtral-mini-transcribe-3-0',
    );
    expect(
      modelOf({}, { stored: { baseUrl: 'https://openrouter.ai/api/v1', model: null }, apiKey: null }),
    ).toBe('mistralai/voxtral-mini-transcribe-3-0');
    expect(modelOf({ AI_TRANSCRIPTION_URL: 'https://notopenrouter.ai.example.test/v1' })).toBe('whisper-1');
  });

  it('never overrides a model the admin chose', () => {
    expect(
      modelOf(openrouter, { stored: { baseUrl: null, model: 'openai/whisper-large-v3' }, apiKey: null }),
    ).toBe('openai/whisper-large-v3');
  });

  it('is the one the admin screen announces', () => {
    expect(defaultModelFor(aiConfigFromEnv(openrouter), inst)).toBe('mistralai/voxtral-mini-transcribe-3-0');
    expect(defaultModelFor(aiConfigFromEnv({}), inst)).toBe('whisper-1');
  });
});
