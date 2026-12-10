import { describe, expect, it } from 'vitest';
import { readBootConfig } from '../bootConfig.ts';
import { AI_OFF, aiConfigFromEnv } from './config.ts';

describe('aiConfigFromEnv', () => {
  it('is off with nothing set, or only blanks', () => {
    expect(aiConfigFromEnv({})).toEqual(AI_OFF);
    expect(aiConfigFromEnv({ AI_PROVIDERS: ' , ' }).providers).toEqual([]);
  });

  it('knows the four providers whether listed or not, with what the environment sets for them', () => {
    const c = aiConfigFromEnv({ AI_PROVIDERS: 'mistral', AI_OLLAMA_URL: 'http://ollama:11434' });
    expect(c.catalog.map((p) => p.id)).toEqual(['ollama', 'openai-compatible', 'mistral', 'anthropic']);
    expect(c.catalog[0]).toMatchObject({ baseUrl: 'http://ollama:11434', trusted: true });
    expect(c.providers).toEqual([c.catalog[2]]);
  });

  it('keeps the order, drops duplicates, ignores case and spaces', () => {
    const c = aiConfigFromEnv({ AI_PROVIDERS: 'Anthropic, mistral,anthropic' });
    expect(c.providers.map((p) => p.id)).toEqual(['anthropic', 'mistral']);
  });

  it('an operator URL makes the provider trusted and takes no user address', () => {
    const c = aiConfigFromEnv({
      AI_PROVIDERS: 'ollama,openai-compatible',
      AI_OLLAMA_URL: 'http://ollama:11434/',
      AI_OPENAI_COMPATIBLE_URL: 'http://vllm.lan:8000/v1',
      AI_OPENAI_COMPATIBLE_LOCAL: 'true',
      AI_OLLAMA_MODEL: 'llama3.2',
    });
    expect(c.providers).toMatchObject([
      { id: 'ollama', baseUrl: 'http://ollama:11434', trusted: true, local: true, defaultModel: 'llama3.2' },
      { id: 'openai-compatible', baseUrl: 'http://vllm.lan:8000/v1', trusted: true, local: true },
    ]);
  });

  it('without an operator URL, the user gives one and it goes through the guard', () => {
    const c = aiConfigFromEnv({ AI_PROVIDERS: 'ollama,openai-compatible' });
    expect(c.providers).toMatchObject([
      { id: 'ollama', baseUrl: null, trusted: false, local: false },
      { id: 'openai-compatible', baseUrl: null, trusted: false, local: false },
    ]);
  });

  it('vendors are https, guarded, with a default model the operator may change', () => {
    const c = aiConfigFromEnv({ AI_PROVIDERS: 'mistral,anthropic', AI_ANTHROPIC_MODEL: 'claude-haiku-5-5' });
    expect(c.providers).toMatchObject([
      { baseUrl: 'https://api.mistral.ai/v1', trusted: false, defaultModel: 'mistral-small-latest' },
      { baseUrl: 'https://api.anthropic.com', trusted: false, defaultModel: 'claude-haiku-5-5' },
    ]);
  });

  it('reads the timeout and the quota', () => {
    const c = aiConfigFromEnv({ AI_TIMEOUT_SECONDS: '30', AI_RUNS_PER_HOUR: '10' });
    expect(c).toMatchObject({ timeoutMs: 30_000, runsPerHour: 10 });
  });

  it('refuses what it cannot apply, naming the variable and not the value', () => {
    const bad: Array<[Record<string, string>, string]> = [
      [{ AI_PROVIDERS: 'openai' }, 'AI_PROVIDERS'],
      [{ AI_OLLAMA_URL: 'ftp://x' }, 'AI_OLLAMA_URL'],
      [{ AI_OPENAI_COMPATIBLE_URL: 'https://u:secretpw@x/v1' }, 'AI_OPENAI_COMPATIBLE_URL'],
      [{ AI_TIMEOUT_SECONDS: '0' }, 'AI_TIMEOUT_SECONDS'],
      [{ AI_RUNS_PER_HOUR: 'lots' }, 'AI_RUNS_PER_HOUR'],
    ];
    for (const [env, name] of bad) {
      expect(() => aiConfigFromEnv(env)).toThrow(name);
      try {
        aiConfigFromEnv(env);
      } catch (err) {
        expect((err as Error).message).not.toContain('secretpw');
      }
    }
  });

  it('a bad value fails the boot config check', () => {
    expect(() =>
      readBootConfig({
        SESSION_SECRET: 'x'.repeat(40),
        ENCRYPTION_KEY: '0'.repeat(64),
        DB_PASSWORD: 'p',
        AI_PROVIDERS: 'nope',
      }),
    ).toThrow(/AI_PROVIDERS/);
  });
});
