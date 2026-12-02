import type { RequestHandler } from 'msw';

/** The mock server of Réglages > Calendar. */
export const calendarHandlers: RequestHandler[] = [];

/** Puts the mock state back as it was (between tests). */
export function resetCalendarMocks() {}
