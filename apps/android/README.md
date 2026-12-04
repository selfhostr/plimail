# plimail for Android

The native Android app: Kotlin, Jetpack Compose, Material 3, minSdk 26.

## Design

The mockups in `docs/design/mobile/` are the reference, shared with iOS: same screens, same French copy
(vouvoiement), the colours of `packages/tokens`. Only native conventions differ (navigation bar, back gesture,
sheets, date pickers). Use the design system: `PlimailTheme.colors.<token>`, `Space`, `Radius`, `FontSize`,
`Size`, `PrimaryButton` / `SecondaryButton` (52 high, 14 corners), `PlimailTextField` (label above, 50 high,
12 corners), `RoundIconButton` (44, top bars), `FootNote`, `PlimailIcons`. Touch targets of 44 dp at least.
Strings live in each module's `res/values/strings.xml` (French, `tools:locale="fr"`).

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
| `core/auth` | `SessionRepository` (signed in or not), `KeystoreSessionStore` (device token sealed with a Keystore key), `DeviceSignIn`, `QrPairing` and `QrApproval` (QR sign-in) |
| `core/designsystem` | `PlimailTheme` (light and dark, colours of `packages/tokens`), `Space`, `Radius`, `FontSize`, buttons |
| `core/testing` | `MainDispatcherExtension` (JUnit 5), `MockServer` (MockWebServer wired like the app) |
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

## Tests

JUnit 5 for JVM tests (`kotlinx-coroutines-test`, Turbine, MockWebServer through `MockServer`). Compose
screenshots run on the JVM with Robolectric and Roborazzi (JUnit 4, through the vintage engine). Never a real
server: mocks, or the local lab.
