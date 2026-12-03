package io.selfhostr.plimail.core.designsystem

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color

/**
 * The colour tokens of the web app (`packages/tokens/src/tokens.ts`), same names, same values, so a screen
 * looks the same on both. `TokensParityTest` fails when the web tokens change and these do not.
 */
@Immutable
data class PlimailColors(
    val canvas: Color,
    val canvasDeep: Color,
    val surface: Color,
    val surfaceRaised: Color,
    val surface2: Color,
    val line: Color,
    val lineStrong: Color,
    val selected: Color,
    val selectedLine: Color,
    val connector: Color,
    val ink: Color,
    val inkBright: Color,
    val inkBody: Color,
    val inkSoft: Color,
    val ink2: Color,
    val ink3: Color,
    val primary: Color,
    val onPrimary: Color,
    val signal: Color,
    val advisory: Color,
    val warning: Color,
    val warningInk: Color,
    val info: Color,
)

val DarkColors = PlimailColors(
    canvas = Color(0xFF07080A),
    canvasDeep = Color(0xFF050607),
    surface = Color(0xFF0B0D10),
    surfaceRaised = Color(0xFF0D0F12),
    surface2 = Color(0xFF111419),
    line = Color(0xFF16191E),
    lineStrong = Color(0xFF23272E),
    selected = Color(0xFF1D2128),
    selectedLine = Color(0xFF2C3340),
    connector = Color(0xFF4B5563),
    ink = Color(0xFFECEEF1),
    inkBright = Color(0xFFFFFFFF),
    inkBody = Color(0xFFD4D7DC),
    inkSoft = Color(0xFFC9CDD3),
    ink2 = Color(0xFF8A919C),
    ink3 = Color(0xFF7A818C),
    primary = Color(0xFFECEEF1),
    onPrimary = Color(0xFF07080A),
    signal = Color(0xFF2FD17C),
    advisory = Color(0xFFF2B033),
    warning = Color(0xFFFF5C5C),
    warningInk = Color(0xFFFF8A8A),
    info = Color(0xFF7DA9FF),
)

val LightColors = PlimailColors(
    canvas = Color(0xFFFCFCFC),
    canvasDeep = Color(0xFFF7F7F7),
    surface = Color(0xFFF6F6F6),
    surfaceRaised = Color(0xFFFFFFFF),
    surface2 = Color(0xFFEFEFEF),
    line = Color(0xFFE6E6E6),
    lineStrong = Color(0xFFD2D2D2),
    selected = Color(0xFFE8E8E8),
    selectedLine = Color(0xFFC8C8C8),
    connector = Color(0xFFA3A3A3),
    ink = Color(0xFF0A0A0A),
    inkBright = Color(0xFF000000),
    inkBody = Color(0xFF262626),
    inkSoft = Color(0xFF333333),
    ink2 = Color(0xFF525252),
    ink3 = Color(0xFF666666),
    primary = Color(0xFF0A0A0A),
    onPrimary = Color(0xFFFCFCFC),
    signal = Color(0xFF0C7A41),
    advisory = Color(0xFF8F5A00),
    warning = Color(0xFFD12A2A),
    warningInk = Color(0xFFB01F1F),
    info = Color(0xFF1F5FC4),
)

/** Token name (`ink2`) to colour, for the parity test. */
internal fun PlimailColors.byName(): Map<String, Color> = mapOf(
    "canvas" to canvas,
    "canvasDeep" to canvasDeep,
    "surface" to surface,
    "surfaceRaised" to surfaceRaised,
    "surface2" to surface2,
    "line" to line,
    "lineStrong" to lineStrong,
    "selected" to selected,
    "selectedLine" to selectedLine,
    "connector" to connector,
    "ink" to ink,
    "inkBright" to inkBright,
    "inkBody" to inkBody,
    "inkSoft" to inkSoft,
    "ink2" to ink2,
    "ink3" to ink3,
    "primary" to primary,
    "onPrimary" to onPrimary,
    "signal" to signal,
    "advisory" to advisory,
    "warning" to warning,
    "warningInk" to warningInk,
    "info" to info,
)
