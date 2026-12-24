import { expect, it } from 'vitest';
import { placeOfAddress, whereOf } from './where.ts';

const DNS: Record<string, string[]> = {
  'openrouter.ai': ['104.18.2.115'],
  'llm.example.org': ['93.184.216.34'],
  'nas.example.org': ['192.168.1.4'],
  'half.example.org': ['93.184.216.34', '10.0.0.4'],
  'gpu.tail1234.ts.net': ['93.184.216.34'],
  'whisper.lan': ['93.184.216.34'],
};
const resolve = async (host: string) => {
  const found = DNS[host];
  if (!found) throw new Error('ENOTFOUND');
  return found;
};

it.each([
  ['openai-compatible', false, 'https://openrouter.ai/api/v1', 'openrouter.ai'],
  ['ollama', false, 'https://llm.example.org:8443', 'llm.example.org'],
  // The operator's own network: the name of the protocol, never that of a machine.
  ['openai-compatible', true, 'https://llm.example.org/v1', 'X'],
  ['openai-compatible', false, 'http://llm:8080/v1', 'X'],
  ['openai-compatible', false, 'http://10.0.0.4/v1', 'X'],
  ['openai-compatible', false, 'https://nas.example.org/v1', 'X'],
  ['openai-compatible', false, 'https://half.example.org/v1', 'X'],
  ['openai-compatible', false, 'https://gone.example.org/v1', 'X'],
  // A vendor has one address: its name says more.
  ['mistral', false, 'https://api.mistral.ai/v1', 'X'],
])('names who gets the text: %s, local %s, %s', async (id, local, baseUrl, label) => {
  expect(await whereOf({ id, label: 'X', local }, baseUrl, resolve)).toEqual({ label, local });
});

it.each([
  'whisper.lan',
  'whisper.lan.',
  'gpu.home.arpa',
  'ollama.corp',
  'nas.intern',
  'gpu.tail1234.ts.net',
  'nas.example.org',
  'stt.local',
])('keeps %s inside, whatever it resolves to', async (host) => {
  expect(await placeOfAddress(`http://${host}:9000/v1`, resolve)).toBe('inside');
});

it('does not say where a name that cannot be looked up is, nor waits for it', async () => {
  expect(await placeOfAddress('https://gone.example.org', resolve)).toBe('unknown');
  const started = Date.now();
  expect(await placeOfAddress('https://slow.example.org', () => new Promise(() => {}))).toBe('unknown');
  expect(Date.now() - started).toBeLessThan(5_000);
});

it('looks a name up once, however many ask at the same time', async () => {
  let asked = 0;
  const slow = async () => {
    asked++;
    await new Promise((done) => setTimeout(done, 20));
    return ['93.184.216.34'];
  };
  const places = await Promise.all(
    Array.from({ length: 5 }, () => placeOfAddress('https://a.example.org', slow)),
  );
  expect(places).toEqual(Array(5).fill({ host: 'a.example.org' }));
  expect(asked).toBe(1);
});
