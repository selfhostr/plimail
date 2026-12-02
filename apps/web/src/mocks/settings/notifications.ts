import type { RequestHandler } from 'msw';

/** The mock server of Réglages > Notifications. */
export const notificationsHandlers: RequestHandler[] = [];

/** Puts the mock state back as it was (between tests). */
export function resetNotificationsMocks() {}
