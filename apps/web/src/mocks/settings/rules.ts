import type { RequestHandler } from 'msw';

/** The mock server of Réglages > Rules. */
export const rulesHandlers: RequestHandler[] = [];

/** Puts the mock state back as it was (between tests). */
export function resetRulesMocks() {}
