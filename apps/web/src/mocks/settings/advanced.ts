import type { RequestHandler } from 'msw';

/** The mock server of Réglages > Advanced. */
export const advancedHandlers: RequestHandler[] = [];

/** Puts the mock state back as it was (between tests). */
export function resetAdvancedMocks() {}
