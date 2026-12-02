import type { RequestHandler } from 'msw';

/** The mock server of Réglages > Security. */
export const securityHandlers: RequestHandler[] = [];

/** Puts the mock state back as it was (between tests). */
export function resetSecurityMocks() {}
