import type { RequestHandler } from 'msw';

/** The mock server of Réglages > Signatures. */
export const signaturesHandlers: RequestHandler[] = [];

/** Puts the mock state back as it was (between tests). */
export function resetSignaturesMocks() {}
