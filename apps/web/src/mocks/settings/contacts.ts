import type { RequestHandler } from 'msw';

/** The mock server of Réglages > Contacts. */
export const contactsHandlers: RequestHandler[] = [];

/** Puts the mock state back as it was (between tests). */
export function resetContactsMocks() {}
