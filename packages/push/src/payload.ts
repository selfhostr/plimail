export type AlertMessage = {
  id: string;
  subject: string | null;
  fromName: string | null;
  fromEmail: string | null;
};

/** What the service worker (frontend/public/sw.js) reads; `unreadCount` is left out when unknown so the badge is not cleared. */
export type PushPayload = {
  title: string;
  body: string;
  icon: string;
  badge: string;
  url: string;
  messageId?: string;
  unreadCount?: number;
};

/** `alertMessages` oldest first, as the engine lists them; the card is about the latest. */
export function newMailPayload(alertMessages: AlertMessage[], alertCount: number): PushPayload {
  const latest = alertMessages[alertMessages.length - 1];
  if (!latest) throw new Error('newMailPayload needs at least one message');
  const payload: PushPayload = {
    title: latest.fromName || latest.fromEmail || 'New mail',
    body: alertCount === 1 ? latest.subject || '(no subject)' : `${alertCount} new messages`,
    icon: '/icon-512.png',
    badge: '/badge-96.png',
    url: latest.id ? `/?m=${latest.id}` : '/',
  };
  // Only a push about one message gets the Mark as read / Archive buttons.
  if (alertCount === 1 && latest.id) payload.messageId = latest.id;
  return payload;
}
