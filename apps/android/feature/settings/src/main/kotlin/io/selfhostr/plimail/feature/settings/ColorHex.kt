package io.selfhostr.plimail.feature.settings

import androidx.compose.ui.graphics.Color

/** `#rrggbb` of the web as a colour; null when it is not one. */
internal fun parseHex(hex: String): Color? {
    val h = hex.removePrefix("#")
    if (h.length != 6 || !h.all { it.isDigit() || it.lowercaseChar() in 'a'..'f' }) return null
    return Color(0xFF000000 or h.toLong(16))
}
