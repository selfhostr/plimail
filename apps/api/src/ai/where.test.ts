import { expect, it } from 'vitest';
import { whereOf } from './where.ts';

it.each([
  ['openai-compatible', false, 'https://openrouter.ai/api/v1', 'openrouter.ai'],
  ['ollama', false, 'https://llm.example.org:8443', 'llm.example.org'],
  // The operator's own network: the name of the protocol, never that of a machine.
  ['openai-compatible', true, 'https://llm.example.org/v1', 'X'],
  ['openai-compatible', false, 'http://llm:8080/v1', 'X'],
  ['openai-compatible', false, 'http://10.0.0.4/v1', 'X'],
  // A vendor has one address: its name says more.
  ['mistral', false, 'https://api.mistral.ai/v1', 'X'],
])('names who gets the text: %s, local %s, %s', (id, local, baseUrl, label) => {
  expect(whereOf({ id, label: 'X', local }, baseUrl)).toEqual({ label, local });
});
