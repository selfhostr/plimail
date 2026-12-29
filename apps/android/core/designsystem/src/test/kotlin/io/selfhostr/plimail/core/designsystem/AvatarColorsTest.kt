package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.graphics.toArgb
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.Test
import java.io.File

class AvatarColorsTest {
    /** The same three on the web and on the iPhone. */
    @Test
    fun `a channel has the colour the web and the iPhone give it`() {
        assertEquals(2, channelColorIndex("00000000-0000-4000-8000-000000000001"))
        assertEquals(6, channelColorIndex("11111111-2222-4333-8444-555555555555"))
        assertEquals(4, channelColorIndex("ABCDEF00-1234-4ABC-9DEF-0123456789AB"))
        assertEquals(4, channelColorIndex("abcdef00-1234-4abc-9def-0123456789ab"))
    }

    @Test
    fun `the colours are the web's, in its order`() {
        val ts = System.getProperty("plimail.tokensCss")?.let { File(it).resolveSibling("avatarColors.ts") }?.takeIf { it.isFile }?.readText()
        assumeTrue(ts != null, "avatarColors.ts not found")
        val web = Regex("""'#([0-9a-f]{6})', //""").findAll(ts!!).map { 0xFF000000.toInt() or it.groupValues[1].toInt(16) }.toList()
        assertEquals(web, AVATAR_COLORS.map { it.toArgb() })
    }
}
