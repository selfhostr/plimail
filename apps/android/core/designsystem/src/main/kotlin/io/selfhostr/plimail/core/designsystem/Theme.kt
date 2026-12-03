package io.selfhostr.plimail.core.designsystem

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight

val LocalPlimailColors = staticCompositionLocalOf { DarkColors }

/** The tokens mapped onto Material 3, so stock components already look like the web app. */
fun PlimailColors.toMaterial(dark: Boolean): ColorScheme {
    val base = if (dark) darkColorScheme() else lightColorScheme()
    return base.copy(
        primary = primary,
        onPrimary = onPrimary,
        primaryContainer = selected,
        onPrimaryContainer = ink,
        secondary = ink2,
        onSecondary = canvas,
        secondaryContainer = surface2,
        onSecondaryContainer = ink,
        tertiary = info,
        onTertiary = canvas,
        background = canvas,
        onBackground = ink,
        surface = canvas,
        onSurface = ink,
        surfaceVariant = surface2,
        onSurfaceVariant = ink2,
        surfaceContainerLowest = canvasDeep,
        surfaceContainerLow = surface,
        surfaceContainer = surface,
        surfaceContainerHigh = surfaceRaised,
        surfaceContainerHighest = surface2,
        outline = lineStrong,
        outlineVariant = line,
        error = warning,
        onError = canvas,
        errorContainer = surface2,
        onErrorContainer = warningInk,
        inverseSurface = ink,
        inverseOnSurface = canvas,
        scrim = androidx.compose.ui.graphics.Color.Black,
    )
}

private val typography = Typography().let { t ->
    t.copy(
        bodySmall = t.bodySmall.copy(fontSize = FontSize.sm),
        bodyMedium = t.bodyMedium.copy(fontSize = FontSize.base),
        bodyLarge = t.bodyLarge.copy(fontSize = FontSize.lg),
        labelSmall = t.labelSmall.copy(fontSize = FontSize.xs),
        labelMedium = t.labelMedium.copy(fontSize = FontSize.sm, fontWeight = FontWeight.Medium),
        labelLarge = t.labelLarge.copy(fontSize = FontSize.base, fontWeight = FontWeight.Medium),
        titleMedium = t.titleMedium.copy(fontSize = FontSize.lg, fontWeight = FontWeight.SemiBold),
        titleLarge = t.titleLarge.copy(fontSize = FontSize.xl, fontWeight = FontWeight.SemiBold),
        headlineSmall = TextStyle(fontSize = FontSize.xl, fontWeight = FontWeight.SemiBold),
    )
}

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(Radius.chip),
    small = RoundedCornerShape(Radius.control),
    medium = RoundedCornerShape(Radius.block),
    large = RoundedCornerShape(Radius.card),
)

/** Light or dark like the system (the web's "Système" choice); the web's default is dark. */
@Composable
fun PlimailTheme(dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val colors = if (dark) DarkColors else LightColors
    CompositionLocalProvider(LocalPlimailColors provides colors) {
        MaterialTheme(colorScheme = colors.toMaterial(dark), typography = typography, shapes = shapes, content = content)
    }
}

/** `PlimailTheme.colors.ink2` for a token Material has no slot for. */
object PlimailTheme {
    val colors: PlimailColors
        @Composable get() = LocalPlimailColors.current
}
