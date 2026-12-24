// Native app push (specs/api/push.md): the Android and iOS apps register with the push relay themselves
// (apps/push-relay, `POST /register`), then give this instance the relay endpoint and their Web Push keys.
// The FCM or APNs device token stays between the app and the relay.
import { z } from 'zod';
import { ErrorBody, OkBody } from '../common.ts';
import { defineRoutes } from '../route.ts';

const SPEC = 'specs/api/push.md';

export const MobilePlatform = z.enum(['android', 'ios']);

/** An install as the device list shows it: never its endpoint or keys. */
export const PushDevice = z.object({
  id: z.string(),
  platform: MobilePlatform,
  /**
   * The device token the registering request was signed in with (bearer); null when a cookie session
   * registered it. The install pushes only while that sign-in is valid.
   */
  deviceTokenId: z.string().nullable(),
  appVersion: z.string(),
  locale: z.string(),
  previews: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastPushAt: z.string().nullable(),
});

const base64url = /^[A-Za-z0-9_-]+$/;

export const RegisterPushDeviceBody = z.object({
  platform: MobilePlatform,
  /** What the relay's `POST /register` answered: `https://<relay>/push/<token>`. */
  endpoint: z.string().min(1).max(2048),
  /** The app's P-256 public key (65 bytes, uncompressed) and 16-byte auth secret, base64url: it decrypts. */
  keys: z.object({
    p256dh: z.string().regex(base64url).min(86).max(88),
    auth: z.string().regex(base64url).min(22).max(24),
    /**
     * The app's X-Wing (ML-KEM-768 + X25519) public key, 1216 bytes base64url without padding, when it can
     * decrypt the post-quantum layer (iOS 26 and later). Absent: RFC 8291 only.
     */
    xwing: z.string().regex(base64url).length(1622).optional(),
  }),
  appVersion: z.string().trim().min(1).max(32),
  /** BCP 47, e.g. `fr-CH`. iOS adds the user's preferences as extensions (`fr-CH-u-hc-h23-mu-celsius`). */
  locale: z
    .string()
    .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,15}$/)
    .max(128),
  /**
   * Let the push carry the sender, the subject and the start of the text. Default false: the app fetches
   * the message.
   */
  previews: z.boolean().optional(),
  /**
   * The pushes this install knows beyond `new_mail`, so the instance sends it only what it can show (an iOS app shows
   * a push it cannot read as « Nouveau message »). Known: `calendar_reminder` (specs/api/push.md#calendar-reminder), `chat` (specs/api/push.md#chat-message).
   * Unknown names are ignored. Each registration replaces the list: absent is none.
   */
  features: z
    .array(z.string().regex(/^[a-z][a-z0-9_]{0,39}$/))
    .max(20)
    .optional(),
});

/** The values of `features` the instance acts on. */
export const PUSH_DEVICE_FEATURES = ['calendar_reminder', 'chat', 'chat_read'] as const;

export const pushRoutes = defineRoutes([
  {
    id: 'push.config',
    method: 'GET',
    path: '/api/push/config',
    auth: 'session',
    responses: {
      200: z.object({
        /** The VAPID key the app registers with the relay (`applicationServerKey`); null without push. */
        vapidPublicKey: z.string().nullable(),
        /** The relay origin (PUSH_RELAY_URL); null when this instance has none: native push is off. */
        relayUrl: z.string().nullable(),
      }),
      401: ErrorBody,
    },
    spec: `${SPEC}#pushconfig`,
  },
  {
    id: 'push.listDevices',
    method: 'GET',
    path: '/api/push/devices',
    auth: 'session',
    responses: {
      200: z.object({
        devices: z.array(PushDevice),
        /** As in `push.config`, so that one call tells an app whether its registration still stands; absent before. */
        vapidPublicKey: z.string().nullable().optional(),
        /** As in `push.config`. */
        relayUrl: z.string().nullable().optional(),
      }),
      401: ErrorBody,
    },
    spec: `${SPEC}#pushlistdevices`,
  },
  {
    id: 'push.registerDevice',
    method: 'POST',
    path: '/api/push/devices',
    auth: 'session',
    body: RegisterPushDeviceBody,
    responses: {
      200: z.object({ device: PushDevice }),
      400: ErrorBody,
      401: ErrorBody,
      409: ErrorBody,
      429: ErrorBody,
      503: ErrorBody,
    },
    spec: `${SPEC}#pushregisterdevice`,
  },
  {
    id: 'push.unregisterDevice',
    method: 'DELETE',
    path: '/api/push/devices/:id',
    auth: 'session',
    params: z.object({ id: z.string() }),
    responses: { 200: OkBody, 400: ErrorBody, 401: ErrorBody, 404: ErrorBody },
    spec: `${SPEC}#pushunregisterdevice`,
  },
]);
