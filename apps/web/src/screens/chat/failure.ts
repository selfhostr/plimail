import { ApiError } from '@plimail/client';
import { tc } from './strings.ts';

/** What to say of an action the server refused: that it was too much in a while (429), else `other`. */
export const failureText = (err: unknown, other: string): string =>
  err instanceof ApiError && err.status === 429 ? tc.tooFast : other;
