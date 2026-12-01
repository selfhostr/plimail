# Plimail push relay

Forwards Web Push (RFC 8030/8291/8292) to native apps: `POST /push/:token` checks the VAPID JWT against the key the device registered, then hands the **still-encrypted** body to FCM (data message) or APNs (mutable alert); the app decrypts it. The relay stores only `token → platform, device token, VAPID key` in SQLite (`node:sqlite`, one file), no user and no mail. The app calls `POST /register {platform, deviceToken, applicationServerKey, sandbox?}` → `{endpoint}` and `DELETE /register/:token {deviceToken}`; a device the provider reports gone is deleted and answered 410, so the instance drops the subscription.

Payload limit: 3000 bytes of ciphertext (2897 of JSON), larger is 413. Base64 of that still fits FCM's and APNs' 4096 bytes; a `packages/push` new-mail payload is about 200–1500 bytes.

Env: `RELAY_PUBLIC_URL` (origin, required; VAPID `aud`), `PORT` (3001), `RELAY_DB` (`./relay.sqlite`), `TRUST_PROXY` (use `X-Forwarded-For` for rate limits), FCM: `FCM_SERVICE_ACCOUNT_FILE`; APNs: `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_KEY_FILE` (.p8), `APNS_BUNDLE_ID`. At least one platform.

Image: `docker build --target push-relay -t plimail-push-relay .`, mount a volume for `RELAY_DB`. Tests (`pnpm --filter @plimail/push-relay test`) use fake FCM/APNs servers only.
