import { describe, expect, it } from 'vitest';
import { aiConfigFromEnv } from './config.ts';
import { effectiveInstance, instanceKeyTarget, parseStoredInstance, personalOffer } from './instance.ts';

const quiet = { error: () => {} };
const ids = (ps: { id: string }[]) => ps.map((p) => p.id);

describe("the instance's account", () => {
  it('takes its defaults from the environment until an admin saves it, personal accounts allowed', () => {
    const config = aiConfigFromEnv({
      AI_PROVIDERS: 'openai-compatible,mistral',
      AI_OPENAI_COMPATIBLE_URL: 'https://openrouter.ai/api/v1',
      AI_OPENAI_COMPATIBLE_MODEL: 'mistralai/mistral-small-3.2-24b-instruct',
    });
    const eff = effectiveInstance(config, { stored: null, apiKey: null });
    expect(eff).toEqual({
      provider: 'openai-compatible',
      baseUrl: null,
      model: null,
      allowPersonal: true,
      dailyLimit: 300,
      fromEnvironment: true,
    });
    expect(ids(personalOffer(config, eff))).toEqual(['openai-compatible', 'mistral']);
    expect(instanceKeyTarget(config.catalog[1], eff)).toEqual({
      userId: 'instance',
      provider: 'openai-compatible',
      baseUrl: 'https://openrouter.ai/api/v1',
    });
  });

  it('offers nothing with nothing set, and every provider once an admin set the instance up alone', () => {
    const config = aiConfigFromEnv({});
    expect(effectiveInstance(config, { stored: null, apiKey: null }).provider).toBeNull();
    expect(personalOffer(config, effectiveInstance(config, { stored: null, apiKey: null }))).toEqual([]);
    const stored = { provider: 'mistral', baseUrl: null, model: null, allowPersonal: true, dailyLimit: null };
    expect(ids(personalOffer(config, effectiveInstance(config, { stored, apiKey: null })))).toEqual([
      'ollama',
      'openai-compatible',
      'mistral',
      'anthropic',
    ]);
    expect(personalOffer(config, { ...stored, allowPersonal: false, fromEnvironment: false })).toEqual([]);
  });

  it('reads a damaged row as everything off, never as the defaults', () => {
    const errors: string[] = [];
    const off = parseStoredInstance('{not json', { error: () => void errors.push('logged') });
    expect(off).toEqual({
      provider: null,
      baseUrl: null,
      model: null,
      allowPersonal: false,
      dailyLimit: 300,
    });
    expect(errors).toHaveLength(1);
    expect(parseStoredInstance('{"provider":"mistral","allowPersonal":"yes"}', quiet)).toEqual({
      provider: 'mistral',
      baseUrl: null,
      model: null,
      allowPersonal: false,
      dailyLimit: 300,
    });
  });

  it('has no daily limit only when an admin chose that: settings saved before get the default', () => {
    const limit = (v: string) => parseStoredInstance(`{"provider":"mistral"${v}}`, quiet).dailyLimit;
    expect(limit('')).toBe(300);
    expect(limit(',"dailyLimit":null')).toBeNull();
    expect(limit(',"dailyLimit":50')).toBe(50);
    expect(limit(',"dailyLimit":"many"')).toBe(300);
    expect(limit(',"dailyLimit":-1')).toBe(300);
  });
});
