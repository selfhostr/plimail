package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class EmojiOnlyTest {
    private fun n(s: String) = emojiOnlyCount(s)

    @Test fun `one emoji and spaces`() {
        assertEquals(1, n("😀"))
        assertEquals(3, n(" 😀 😀\n😀 "))
    }

    @Test fun `skin tone is one`() = assertEquals(1, n("👍🏽"))

    @Test fun `zwj family is one`() {
        assertEquals(1, n("👨‍👩‍👧‍👦"))
        assertEquals(1, n("🏃‍♀️"))
        assertEquals(1, n("🏳️‍🌈"))
    }

    @Test fun `flags are one each`() {
        assertEquals(1, n("🇨🇭"))
        assertEquals(2, n("🇨🇭🇫🇷"))
        assertEquals(1, n("🏴󠁧󠁢󠁥󠁮󠁧󠁿"))
        assertEquals(0, n("🇨"))
    }

    @Test fun `keycaps are one`() {
        assertEquals(1, n("1️⃣"))
        assertEquals(1, n("#⃣"))
        assertEquals(3, n("1️⃣2️⃣3️⃣"))
    }

    @Test fun `plain digits and symbols are text`() {
        assertEquals(0, n("1"))
        assertEquals(0, n("#"))
        assertEquals(0, n("123"))
        assertEquals(0, n("©"))
        assertEquals(0, n("™"))
        assertEquals(1, n("©️"))
        assertEquals(1, n("❤️"))
        assertEquals(0, n("❤"))
    }

    @Test fun `text with emoji is not emoji only`() {
        assertEquals(0, n("hi 😀"))
        assertEquals(0, n("😀!"))
        assertEquals(0, n(""))
        assertEquals(0, n("   "))
    }

    @Test fun `sizes`() {
        assertEquals(EmojiSize.VeryLarge, emojiSizeOf("😀"))
        assertEquals(EmojiSize.VeryLarge, emojiSizeOf("😀😀😀"))
        assertEquals(EmojiSize.Large, emojiSizeOf("😀😀😀😀"))
        assertEquals(EmojiSize.Large, emojiSizeOf("😀".repeat(10)))
        assertEquals(EmojiSize.Ordinary, emojiSizeOf("😀".repeat(11)))
        assertEquals(EmojiSize.Ordinary, emojiSizeOf("ok"))
    }

    @Test fun `the glyphs of a message that is only emoji`() {
        assertEquals(listOf("👍", "🎉"), emojiGlyphs(" 👍  🎉\n"))
        assertEquals(emptyList<String>(), emojiGlyphs("salut 👍"))
    }

    @Test fun `the boxes are the web's`() {
        assertEquals(EmojiBox(56, 48), EmojiSize.VeryLarge.box())
        assertEquals(EmojiBox(40, 32), EmojiSize.Large.box())
        assertEquals(null, EmojiSize.Ordinary.box())
    }
}
