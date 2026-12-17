package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/**
 * The speech bubble of « Messagerie », drawn by hand as an outline in the light line of [Symbols] (same 960
 * viewport, y from -960 to 0): the outer shape clockwise, the inner one against it, so the middle is empty.
 */
val Symbols.Chat: ImageVector by lazy {
    val d = "M100-100V-820Q100-860 140-860H820Q860-860 860-820V-340Q860-300 820-300H240Z" +
        "M145-210L198-345H815V-815H145Z"
    ImageVector.Builder("Chat", 24.dp, 24.dp, 960f, 960f).apply {
        addGroup(translationY = 960f)
        addPath(PathParser().parsePathString(d).toNodes(), fill = SolidColor(Color.Black))
        clearGroup()
    }.build()
}
