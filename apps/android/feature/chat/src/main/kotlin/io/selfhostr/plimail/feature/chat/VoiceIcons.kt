package io.selfhostr.plimail.feature.chat

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/** The few glyphs of the voice notes that the shared Symbols set does not have: Material icons (Apache 2.0), 24 dp viewport. */
internal object VoiceIcons {
    private fun icon(name: String, path: String): ImageVector = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
        addPath(PathParser().parsePathString(path).toNodes(), fill = SolidColor(Color.Black))
    }.build()

    val Mic: ImageVector by lazy {
        icon(
            "Mic",
            "M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" +
                "M17.3 11c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z",
        )
    }
    val Play: ImageVector by lazy { icon("Play", "M8 5v14l11-7z") }
    val Pause: ImageVector by lazy { icon("Pause", "M6 19h4V5H6v14zM14 5v14h4V5h-4z") }
    val Stop: ImageVector by lazy { icon("Stop", "M6 6h12v12H6z") }
    val Sparkle: ImageVector by lazy {
        icon("Sparkle", "M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z")
    }
}
