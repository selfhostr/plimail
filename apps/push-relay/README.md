# Plimail push relay

Takes Web Push (RFC 8030/8291/8292, aes128gcm) for the native apps and forwards it **still encrypted** to APNs (HTTP/2, ES256 token renewed every 40 min) or FCM HTTP v1 (service account OAuth2); the app decrypts. A Rust program (axum, sqlx) in a static image, outside the pnpm workspace. It stores only `endpoint token → platform, device token, VAPID key` (SQLite).

- Instance side: the app reads `push.config` (VAPID key, relay origin), registers here, then gives the instance the endpoint and its keys with `push.registerDevice` (specs/api/push.md). The FCM/APNs token never reaches the instance; the instance drops the install on 404/410.
- App: `POST /register {platform, deviceToken, applicationServerKey, sandbox?, bundleId?}` → `{endpoint}`; `DELETE /register/:token {deviceToken}`.
- Instance: `POST /push/:token` with VAPID and `X-Relay-Token` (sent by `packages/push` when `PUSH_RELAY_URL` and `PUSH_RELAY_TOKEN` are set). The relay starts only with `RELAY_INSTANCES`. A server that already pushed with a listed token is then known by its VAPID key, and its signature alone is enough. Neither, 401.
- Several names (`RELAY_PUBLIC_URL`, `RELAY_OTHER_PUBLIC_URLS`): a push may be signed for any of them, and the endpoint given to a phone is under the name it asked (`Host`), because an instance refuses an endpoint of another name than its own. The path of the endpoint is the same under each. A proxy in front must keep `Host`, or send `X-Forwarded-Host` with `TRUST_PROXY=true`.
- Cutting a server off: **removing its token is not enough**, its key is known. Put its key, or the 12 characters that the log gives as `instance key noted … key=`, in `RELAY_BLOCKED_KEYS`: it gets 403 and keeps its phones, so that lifting the block is enough.
- Answers: 410 when APNs/FCM say the device is gone (the instance drops the subscription), 413 above 3000 bytes, 429 over the limits (endpoint, device, instance), 502 after a bounded exponential backoff on 429/5xx.
- What deletes a phone, since the instance drops it too on a 410:
  - only an answer about the device itself (`UNREGISTERED`, an invalid token; `Unregistered`, `ExpiredToken`, `BadDeviceToken`), and only once the same credentials (Firebase project; app and gateway at Apple) had a push accepted since the relay started. A wrong Firebase project (`SENDER_ID_MISMATCH`, a 404 about anything else) or a wrong app id (`DeviceTokenNotForTopic`, `BadTopic`…) is a 502, deletes nothing and writes an `ALERT` line;
  - at most `RELAY_MAX_DELETIONS` (20) phones already served in 24 hours for each platform, or one for ten deliveries if that is more. Past it nothing is deleted (502) and the log says `ALERT` until the relay is restarted;
  - the TTL below, unless it would take more than that number and more than a tenth of all registrations at once (a wrong clock): then none, and an `ALERT`.
- Registrations: open to the apps (they hold no instance token), so anyone can send made-up ones. What bounds them:
  - 10 a minute per IPv4 address or IPv6 /64, and 120 new devices a minute per IPv6 /48;
  - at most 32 instances per device token (a new one drops the device's least recently used);
  - a TTL (`RELAY_REGISTRATION_TTL_DAYS`, default 270: deleted when no push was delivered and the app did not register again for that long), 60 days when no push was ever delivered and no allowed instance uses the server key;
  - a total cap (`RELAY_MAX_REGISTRATIONS`, default 1000000). A full relay deletes, a few at a time, the oldest registrations that never got a push, those whose server key no allowed instance uses first, and answers 503 only when there are none. A phone that got a push never gives way. The log says `relay filling up` at 50 and 80 %.
- Pushes: 600 a minute per instance, all of it there to use while no device takes far more than the others; 60 more for urgent ones (`Urgency: high`), and silent ones (`low`) give way from 450 on. Every answer to an instance says its limit (`X-Push-Limit`, pushes a minute); a 429 says in `Retry-After` when the minute ends.
- The SQLite file is the one of the relays before it (the Node one, then the Rust one shared with dumbmonit), and they can still open it, even at the same time as this one: new tables are added, the existing ones do not change. The Node relay does not note which phones it reached: after more than a day of it, this one counts every registration as used on the day it is back.
- Logs carry 12-character hashes, never a device token, endpoint token or payload.

Config: [`relay.env.example`](relay.env.example). Image, from the root of the repository: `docker build -f apps/push-relay/Dockerfile -t plimail-push-relay .`; it runs as user 65532, with a volume on `RELAY_DB`. Limit the size of the container's log (`--log-opt max-size=10m --log-opt max-file=5`).

Work on it, in this folder: `cargo test`, `cargo clippy --all-targets -- -D warnings`, `cargo fmt`. Tests use fake APNs/FCM and generated keys only. Licences of the crates: `deny.toml` says which are allowed, `notices.sh` writes their texts into the image (`/licenses`).
