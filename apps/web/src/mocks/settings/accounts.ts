import type { RequestHandler } from 'msw';

/** The mock server of Réglages > Accounts. */
export const accountsHandlers: RequestHandler[] = [];

/** Puts the mock state back as it was (between tests). */
export function resetAccountsMocks() {}
