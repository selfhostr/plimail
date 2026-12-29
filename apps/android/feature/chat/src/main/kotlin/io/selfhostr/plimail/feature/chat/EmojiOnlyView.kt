package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** The sizes of the web's `BigEmoji.module.css`: the box and the glyph of an emoji alone (dp), 1 to 3 or 4 to 10. */
internal data class EmojiBox(val boxDp: Int, val fontDp: Int)

internal fun EmojiSize.box(): EmojiBox? = when (this) {
    EmojiSize.VeryLarge -> EmojiBox(56, 48)
    EmojiSize.Large -> EmojiBox(40, 32)
    EmojiSize.Ordinary -> null
}

/** The emoji of an emoji-only message, large, each in its own box: 56 dp (1 to 3) or 40 dp (4 to 10). They do not move. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun EmojiOnlyText(text: String, size: EmojiSize, modifier: Modifier = Modifier) {
    val box = size.box() ?: return
    val glyphs = remember(text) { emojiGlyphs(text) }
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        glyphs.forEach { EmojiGlyph(it, box) }
    }
}

@Composable
private fun EmojiGlyph(glyph: String, box: EmojiBox) {
    val density = LocalDensity.current
    // The boxes follow the user's font size, as the web's follow the text size: sp, not dp.
    val boxDp = with(density) { box.boxDp.sp.toDp() }
    val px = with(density) { boxDp.roundToPx() }
    val fontSp = box.fontDp.sp
    var shrink by remember(glyph) { mutableStateOf(1f) }
    Box(Modifier.size(boxDp), contentAlignment = Alignment.Center) {
        Text(
            glyph,
            style = TextStyle(fontSize = fontSp * shrink, lineHeight = fontSp * shrink),
            softWrap = false,
            maxLines = 1,
            overflow = TextOverflow.Visible,
            // A sequence this phone draws wider than its box (an emoji it does not know, drawn as several) shrinks to fit.
            onTextLayout = { layout -> if (layout.size.width > px && px > 0) shrink = (shrink * px / layout.size.width).coerceAtLeast(0.3f) },
            modifier = Modifier.wrapContentSize(unbounded = true),
        )
    }
}
