# Plimail push relay

Takes Web Push (RFC 8030/8291/8292, aes128gcm) for the native apps and forwards it **still encrypted** to APNs (HTTP/2, ES256 token renewed every 40 min) or FCM HTTP v1 (service account OAuth2); the app decrypts. It stores only `endpoint token → platform, device token, VAPID key` (SQLite, `node:sqlite`).

- Instance side: the app reads `push.config` (VAPID key, relay origin), registers here, then gives the instance the endpoint and its keys with `push.registerDevice` (specs/api/push.md). The FCM/APNs token never reaches the instance; the instance drops the install on 404/410.
- App: `POST /register {platform, deviceToken, applicationServerKey, sandbox?}` → `{endpoint}`; `DELETE /register/:token {deviceToken}`.
- Instance: `POST /push/:token` with VAPID and `X-Relay-Token` (sent by `packages/push` when `PUSH_RELAY_URL` and `PUSH_RELAY_TOKEN` are set). No listed token, 401: the relay starts only with `RELAY_INSTANCES`.
- Answers: 410 when APNs/FCM say the device is gone (the instance drops the subscription), 413 above 3000 bytes, 429 over the limits (endpoint, device, instance), 502 after a bounded exponential backoff on 429/5xx.
- Logs carry 12-character hashes, never a device token, endpoint token or payload.

Config: [`relay.env.example`](relay.env.example). Image: `docker build --target push-relay .`, a volume on `RELAY_DB`. Tests use fake APNs/FCM servers and generated keys only.
