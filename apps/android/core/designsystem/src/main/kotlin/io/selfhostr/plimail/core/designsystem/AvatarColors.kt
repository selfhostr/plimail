package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.graphics.Color

/**
 * The grounds of the round avatars, the web's list (`packages/tokens/src/avatarColors.ts`, which `AvatarColorsTest` reads):
 * the order is part of the contract, a colour is only added at the end. White is readable on each, in both themes.
 */
val AVATAR_COLORS: List<Color> = listOf(
    Color(0xFF7A3F2C), // rust
    Color(0xFF2C5F52), // green
    Color(0xFF8D3F8D), // magenta
    Color(0xFF576D31), // moss
    Color(0xFF2B4A7F), // blue
    Color(0xFF8A5A1F), // amber
    Color(0xFF366D78), // teal
    Color(0xFF8D3F5C), // rose
    Color(0xFF34743F), // forest
    Color(0xFF5B3B7A), // violet
    Color(0xFF6B6A28), // olive
    Color(0xFF55606F), // slate
)

/** The text on every one of [AVATAR_COLORS]. */
val AVATAR_TEXT = Color.White

/** The colours a channel may get: a constant, so that a colour added to the list changes no channel. */
private const val CHANNEL_COLORS = 12u

/**
 * The colour of a channel, an index into [AVATAR_COLORS]: FNV-1a (32 bits) of its id in lower case. The web and the
 * iPhone compute the same, so a channel has one colour everywhere and nothing is stored.
 */
fun channelColorIndex(id: String): Int {
    var hash = 0x811c9dc5u
    for (byte in id.lowercase().encodeToByteArray()) hash = (hash xor byte.toUByte().toUInt()) * 0x01000193u
    return (hash % CHANNEL_COLORS).toInt()
}

fun channelColor(id: String): Color = AVATAR_COLORS[channelColorIndex(id)]
