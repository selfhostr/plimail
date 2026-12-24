// Server notifications: what the browser cannot see by itself (an inbox rule that failed during a sync,
// an AI quota reached), kept per user. Behaviour: specs/api/notifications.md.
import { z } from 'zod';
import { ErrorBody, OkBody, queryInt } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/notifications.md';

export const NotificationKind = z.enum([
  'rule_failed',
  'ai_quota',
  'new_sign_in',
  'security',
  'calendar_share',
]);

export const ServerNotification = z.object({
  id: z.string(),
  kind: NotificationKind,
  at: z.string(),
  title: z.string(),
  detail: z.string().nullable(),
  accountId: z.string().nullable(),
  /** `rule_failed`: the rule id. */
  ref: z.string().nullable(),
  read: z.boolean(),
});

export const notificationsRoutes = defineRoutes([
  {
    id: 'notifications.list',
    method: 'GET',
    path: '/api/notifications',
    auth: 'session',
    query: z.object({ limit: queryInt(z.string()).optional() }),
    responses: {
      200: z.object({ notifications: z.array(ServerNotification), unread: z.number().int().nonnegative() }),
      400: ErrorBody,
      401: ErrorBody,
    },
    spec: `${SPEC}#notificationslist`,
  },
  {
    id: 'notifications.markRead',
    method: 'POST',
    path: '/api/notifications/read',
    auth: 'session',
    body: z.union([
      z.object({ ids: z.array(z.string()).min(1).max(200) }),
      z.object({ all: z.literal(true) }),
    ]),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody },
    spec: `${SPEC}#notificationsmarkread`,
  },
  {
    id: 'notifications.clear',
    method: 'DELETE',
    path: '/api/notifications',
    auth: 'session',
    responses: { 200: OkBody, 401: ErrorBody },
    spec: `${SPEC}#notificationsclear`,
  },
]);
