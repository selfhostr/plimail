# plimail for Android

The native Android app: Kotlin, Jetpack Compose, Material 3, minSdk 26.

## Design

The mockups in `the mobile mockups/` are the reference, shared with iOS: same screens, same French copy
(vouvoiement), the colours of `packages/tokens`. Only native conventions differ (navigation bar, back gesture,
sheets, date pickers). Use the design system: `PlimailTheme.colors.<token>`, `Space`, `Radius`, `FontSize`,
`Size`, `PrimaryButton` / `SecondaryButton` (52 high, 14 corners), `PlimailTextField` (label above, 50 high,
12 corners), `RoundIconButton` (44, top bars), `FootNote`, `PlimailIcons`. Touch targets of 44 dp at least.
Strings live in each module's `res/values-fr/strings.xml` (French, what a text is written in) and
`res/values/strings.xml` (English, what a phone in a language other than fr, en, de, it reads), with `values-de` and
`values-it` beside them.
Icons come from one set, `Symbols` (Material Symbols Rounded, weight 500, Apache-2.0), the closest open match to
the SF Symbols of iOS: `core/designsystem/symbols/generate.mjs` writes it and holds the map to each SF Symbol. Never
copy SF Symbols, they may not be redistributed.

## Build

JDK 17 and the Android SDK (platform 35). From this folder:

```bash
./gradlew :core:network:generateApiClient   # the API client, from the OpenAPI spec
./gradlew lint test assembleDebug           # what CI runs (.github/workflows/android.yml)
./gradlew test -Proborazzi.test.record=true # also writes the JVM screenshots (feature/*/build/outputs/roborazzi)
./gradlew connectedDebugAndroidTest         # instrumented tests, on a device or an emulator
```

## Modules

| Module | Content |
| --- | --- |
| `app` | `MainActivity`, `PlimailNavHost` (one NavHost, the auth state picks the graph), Hilt application |
| `core/network` | the generated client (`io.selfhostr.plimail.api.endpoints.<Tag>Api`, `...api.models`), OkHttp, `CurrentServer`, `bodyOrThrow` |
| `core/auth` | `SessionRepository` (signed in or not), `KeystoreSessionStore` (device token sealed with a Keystore key), `DeviceSignIn`, `DeviceTokenRefresher`, `AppLock`, `QrPairing` and `QrApproval` (QR sign-in) |
| `core/designsystem` | `PlimailTheme` (light and dark, colours of `packages/tokens`), `Space`, `Radius`, `FontSize`, buttons |
| `core/push` | native push: `PushRegistrar` (relay and `push.register/unregisterDevice`), `WebPush` (aes128gcm decryption), `PlimailMessagingService` (FCM), `NewMailNotifier`, keys sealed by a Keystore key |
| `core/database` | `MailCache` and `KeptMail` (Room, private files): the last lists, accounts, folders and opened messages, and the recent mail kept by itself with its attachments |
| `core/testing` | `MainDispatcherExtension` (JUnit 5), `MockServer` (MockWebServer wired like the app), `MemoryMailCache`, `TestNetwork` |
| `feature/lock` | the lock screen (PIN pad, biometric prompt), drawn over the app by `MainActivity` while locked |
| `feature/login` | sign-in with password and second factor (TOTP, recovery code, email code); the QR scan (CameraX and ZXing): pair this phone (flow A) or approve a browser (flow B) |

A screen is a `feature/<name>` module with `plugins { id("plimail.android.feature") }`: Compose, Hilt,
navigation, the core modules and the test stack come with it (`build-logic/`). It exposes a
`NavGraphBuilder.<name>Graph(...)` extension and `@Serializable` destinations, and the app adds the graph.

## The API client

Generated at build time, never written by hand. The spec is `packages/contract/openapi.json` (written from the
zod contract). openapi-generator 7.28 (`kotlin`, `jvm-retrofit2`, kotlinx.serialization, coroutines) with
`generateOneOfAnyOfWrappers`, the options `packages/contract/scripts/kotlin-client.sh` checks on the contract
side. `PrepareOpenApiSpec` (in `build-logic`) only keeps the tags listed in `apiTags` and turns a query
parameter that is one value or a list into the list. Everything about generation is at the top of
`core/network/build.gradle.kts`.

A union (`anyOf` / `oneOf`) is a sealed interface with one value class per case
(`AuthDeviceLogin200Response.DeviceSignedInBodyValue`...): use `when` on it (see `DeviceSignIn.toStep`). The
decoder tries the cases in the spec's order. Calls answer `retrofit2.Response`: use `bodyOrThrow()` to get the
body or an `ApiException` with the `{ error, code }` body. A JSON `number` is a `BigDecimal` (decoded by
`BigDecimalSerializer`, registered in `PlimailHttp.json`), and an enum in a query or path is sent by its wire
value (`EnumValueConverterFactory`).

`PlimailHttp.json` leaves nulls out (`explicitNulls = false`), so `T? = null` means "not sent". A PATCH that
clears a field needs an explicit `null`: every optional nullable property of a PATCH request body is a
`Patch<T>` instead (`PrepareOpenApiSpec` marks it, `core/network/openapi-templates` types it), defaulting to
`Patch.Absent` (not sent). `Patch.Null` sends `null`, `Patch.Value(v)` sends `v`; `Patch.of(v)` clears when `v`
is null, `Patch.ofNotNull(v)` leaves the field out. Example:
`calendarApi.calendarUpdateEvent(id, UpdateEventBody(location = Patch.Null, reminderMinutes = Patch.Value(15)))`.
Every other property and request is unchanged.

## Session

- **Token refresh.** `PlimailApplication` watches the process lifecycle: at start and on each return to the
  foreground, `DeviceTokenRefresher` calls `auth.deviceRefresh` when the token is a day old or ends in less than
  7 days (`expiresAt`, never shown). One refresh at a time; the new token is stored before the old one is
  dropped; an answer lost on the way is asked again once with the old token, inside the server's 5 minutes.
- **Dead token.** `InvalidTokenInterceptor` sees a `401 invalid_token` to the current token on any call:
  `SessionRepository` forgets it and the app shows the sign-in.
- **Lock.** `auth.lock` is for browser sessions (`400 device_session` with a token): `AppLock` locks the app
  after `autoLockMinutes` (a server preference, shared with the web) in the background, when the user has a
  PIN. `auth.unlock` checks the PIN; its 5th failure signs the device out. Réglages > Verrouillage sets,
  changes and removes the PIN, the delay, and the biometric unlock (a convenience of the phone over the PIN).

## Offline

`MailCache` (`core/database`, Room) keeps what the server last sent: the first 500 rows of each list read, the
accounts and their folders, and the last 200 messages opened with their bodies (as first shown, without the
remote images). The server is the truth: a first page read replaces the list kept, a next page is appended,
archived or deleted mail leaves it, and nothing kept is ever sent back. A list not yet read since the start
shows what was kept, then the server's answer; the reader shows the kept message at once and replaces it by the
server's, and forgets one the server answers 404 for. An account gone from
`accounts.list` takes its mail off the phone; sign-out (or a dead token) deletes everything, and an erase
cut short by the end of the process is finished before the next start reads anything. All of it is in the app's
private storage and never backed up.

`OfflineMail` (`feature/mail-list`, `offline/`) fills `KeptMail` without the user doing anything, by the rule of
`specs/mobile-offline.md`: 30 days of the inboxes and sent folders and their starred mail, bodies and attachments,
500 MB at most. Its numbers are in `OfflineRules`. A pass runs after a list refresh, and as ordinary WorkManager
work on a new-mail push, when the app leaves the screen before the end, and every hour (`OfflineWork`). It uses the
`@Background` client (two requests at a time) and gives way to the requests of the user (`UserRequests`). Whatever
is written after a request goes through `guarded(generation)`, so that nothing is written after an erase.

Background work never renews the device token (`AppOnScreen`). A `401` of the API on the session ends it and erases the
mail wherever it is found out (`SessionRepository.refused`), but one that may be of a token just replaced is first checked
with the kept token. The sign-in screen then says why (`SessionRepository.ended`).

`PhoneContacts` (`feature/contacts`, `phone/`) shows the contacts in the phone for who turns it on, one way, by the rule of
`specs/mobile-phone-contacts-android.md`. It writes with `WRITE_CONTACTS` alone: never ask for `READ_CONTACTS`.

`NetworkMonitor` (`core/network`) follows the default network: without one, a thin « Hors ligne » banner sits
over the app, actions that change mail (read, star, archive, delete, move) are refused at once with a toast
rather than queued, and the list is read again when the network comes back.

## Tests

JUnit 5 for JVM tests (`kotlinx-coroutines-test`, Turbine, MockWebServer through `MockServer`). Compose
screenshots run on the JVM with Robolectric and Roborazzi (JUnit 4, through the vintage engine). Never a real
server: mocks, or the local lab.

## Push

FCM through the push relay (`apps/push-relay`, specs/api/push.md): the relay forwards the instance's encrypted
Web Push to FCM as a data-only message (`data.p`, the `aes128gcm` ciphertext in base64url), and
`PlimailMessagingService` decrypts it with this install's P-256 key and auth secret (RFC 8291), then shows it.
No google-services.json and no Google services plugin: Firebase is set up by hand from four Gradle properties,

```properties
# ~/.gradle/gradle.properties, or -P on the command line
plimail.fcm.projectId=...
plimail.fcm.applicationId=1:...:android:...
plimail.fcm.apiKey=...
plimail.fcm.senderId=...
```

Without them the app builds and runs with push off, and Réglages > Notifications says so. The CI debug APK
carries them when the repository variables `PLIMAIL_FCM_PROJECT_ID`, `PLIMAIL_FCM_APPLICATION_ID`,
`PLIMAIL_FCM_API_KEY` and `PLIMAIL_FCM_SENDER_ID` are set. The whole chain (relay, instance, phone) is in
`the installation guide (https://selfhostr.io/plimail/docs/install/)`, Troubleshooting.
Push stays off until the user turns on "Sur ce téléphone" (which asks for the notification permission on
Android 13 and later); sign-out unregisters the phone from the instance and the relay and forgets the keys.


## Voice rooms (LiveKit) and their licences

`feature/rooms` carries the media of the voice rooms with the LiveKit Android SDK, behind the `RoomEngine`
interface (only `LiveKitRoomEngine` touches it; tests use a fake). The app has no licence screen; what it ships
for the rooms, checked in the POMs on Maven Central (and JitPack for the one fork):

| Artifact | Version | Licence |
|---|---|---|
| io.livekit:livekit-android | 2.32.0 | Apache-2.0 |
| io.livekit:livekit-ffi-android | 0.13.2 | Apache-2.0 |
| io.github.webrtc-sdk:android-prefixed | 150.7871.10 | BSD-3-Clause |
| com.github.davidliu:audioswitch (fork of Twilio's AudioSwitch) | commit 039a35ae (JitPack) | Apache-2.0 |
| javax.sip:android-jain-sip-ri (and its parent jain-sip) | 1.3.0-91 | public domain (NIST) |
| com.google.protobuf:protobuf-javalite | 3.25.9 | BSD-3-Clause |
| com.auth0.android:jwtdecode | 2.0.2 | MIT |
| com.vdurmont:semver4j | 3.1.0 | MIT |
| net.java.dev.jna:jna | 5.19.1 | LGPL-2.1-or-later or Apache-2.0: we take Apache-2.0 |

The AudioSwitch fork is the only artifact outside Maven Central; `settings.gradle.kts` lets JitPack serve that
group only. The original `com.twilio:audioswitch` (Central) cannot replace it: LiveKit calls members only the fork
has (`CommDeviceAudioSwitch`, `focusMode`, `audioAttributeUsageType`). Without it the app would need its own
audio routing and `AudioSwitchHandler` replaced.

The release APK keeps the `arm64-v8a` and `armeabi-v7a` native libraries (WebRTC is about 12 MB per CPU); debug
adds `x86_64` for emulators.
