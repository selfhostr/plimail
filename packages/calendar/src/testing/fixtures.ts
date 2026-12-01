import { readFileSync } from 'node:fs';

/** A file of src/fixtures, as text. */
export const fixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
