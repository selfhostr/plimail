package io.selfhostr.plimail.core.designsystem

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.graphics.vector.rememberVectorPainter
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * The app icon (app/src/main/res/drawable/ic_launcher_foreground.xml, apps/web/pwa-public/favicon.svg): the light
 * tray on its dark rounded square, in its own colours in both themes. The sign-in welcome and the start-up screen
 * show it at [AppIconSize]; the system splash (`splash_icon.xml`) draws the same shape at the same size.
 */
@Composable
fun AppIcon(modifier: Modifier = Modifier, size: Dp = AppIconSize) {
    Image(rememberVectorPainter(AppIconVector), contentDescription = null, modifier = modifier.size(size))
}

/** 104 dp, corners of 26 dp (16 of the 64 viewport). */
val AppIconSize: Dp = 104.dp

private val AppIconVector: ImageVector by lazy {
    val light = SolidColor(Color(0xFFECEEF1))
    ImageVector.Builder("PlimailAppIcon", 64.dp, 64.dp, 64f, 64f).apply {
        addPath(
            PathParser().parsePathString("M16 0H48A16 16 0 0 1 64 16V48A16 16 0 0 1 48 64H16A16 16 0 0 1 0 48V16A16 16 0 0 1 16 0Z").toNodes(),
            fill = SolidColor(Color(0xFF111419)),
        )
        listOf("M11 35 19 17H45L53 35V47H11Z", "M11 35H23L27 41H37L41 35H53").forEach {
            addPath(
                PathParser().parsePathString(it).toNodes(),
                stroke = light,
                strokeLineWidth = 4.5f,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
        addPath(PathParser().parsePathString("M25 26H39").toNodes(), stroke = SolidColor(Color(0xFFE5E5E5)), strokeLineWidth = 4f, strokeLineCap = StrokeCap.Round)
    }.build()
}
