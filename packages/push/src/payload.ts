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
  /** Number of messages the push is about; the body says "N new messages" in English, the service worker localizes it from this. */
  count?: number;
  /** Unread INBOX mail only: Android adds the counts of its notifications up, so it keeps this meaning. */
  unreadCount?: number;
  /** What the app icon shows: unread mail plus unread chat messages. Left out when either could not be read. */
  badgeCount?: number;
};

/** aes128gcm record: 86-byte header (salt, record size, key id length, 65-byte key id), 16-byte tag, 1 padding delimiter. */
export const AES128GCM_OVERHEAD = 86 + 16 + 1;
/** The native relay (apps/push-relay) refuses a ciphertext above this; Web Push allows 4096 per record. */
export const MAX_CIPHERTEXT_BYTES = 3000;
/** Largest JSON body that still encrypts to at most MAX_CIPHERTEXT_BYTES. */
export const MAX_PAYLOAD_JSON_BYTES = MAX_CIPHERTEXT_BYTES - AES128GCM_OVERHEAD;
/** The title is the short field; the subject gets whatever remains. */
const MAX_TITLE_JSON_BYTES = 400;
const ELLIPSIS = '\u2026';

const encoder = new TextEncoder();
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** Bytes `text` takes inside a JSON string, escapes included. */
const jsonBytes = (text: string) => encoder.encode(JSON.stringify(text)).length - 2;

/** Cuts `text` to at most `max` JSON bytes on a grapheme boundary, ending in an ellipsis when it was cut. */
export function truncateGraphemes(text: string, max: number): string {
  if (jsonBytes(text) <= max) return text;
  const room = max - jsonBytes(ELLIPSIS);
  let used = 0;
  let out = '';
  for (const { segment } of segmenter.segment(text)) {
    used += jsonBytes(segment);
    if (used > room) break;
    out += segment;
  }
  return out + ELLIPSIS;
}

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
    count: alertCount,
  };
  // Only a push about one message gets the Mark as read / Archive buttons.
  if (alertCount === 1 && latest.id) payload.messageId = latest.id;

  // The sender and subject are free text of any length; keep the encrypted body inside the relay's cap.
  // The unread counts are added later, so room is reserved for their widest values (and the count's).
  const frame = JSON.stringify({
    ...payload,
    title: '',
    body: '',
    count: Number.MAX_SAFE_INTEGER,
    unreadCount: Number.MAX_SAFE_INTEGER,
    badgeCount: Number.MAX_SAFE_INTEGER,
  });
  const room = MAX_PAYLOAD_JSON_BYTES - encoder.encode(frame).length;
  payload.title = truncateGraphemes(payload.title, Math.min(MAX_TITLE_JSON_BYTES, room));
  payload.body = truncateGraphemes(payload.body, room - jsonBytes(payload.title));
  return payload;
}
