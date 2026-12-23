package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

// The web's rules (apps/web/src/emoji/animated.ts, emojiOnly.ts, BigEmoji.module.css), on the JVM.
class EmojiAnimTest {
    @Test
    fun `glyphs are the emoji of a message that is only emoji`() {
        assertEquals(listOf("👍", "🎉"), emojiGlyphs(" 👍  🎉\n"))
        assertEquals(listOf("👍🏽"), emojiGlyphs("👍🏽"))
        assertEquals(listOf("👨‍👩‍👧‍👦", "🇨🇭"), emojiGlyphs("👨‍👩‍👧‍👦🇨🇭"))
        assertEquals(listOf("❤️"), emojiGlyphs("❤️"))
        assertTrue(emojiGlyphs("salut 👍").isEmpty())
        assertTrue(emojiGlyphs("").isEmpty())
        assertEquals(3, emojiOnlyCount("👍👍👍"))
    }

    @Test
    fun `the size classes are the web's, 1 to 3 then 4 to 10`() {
        assertEquals(EmojiSize.VeryLarge, emojiSizeOf("👍👍👍"))
        assertEquals(EmojiSize.Large, emojiSizeOf("👍👍👍👍"))
        assertEquals(EmojiSize.Large, emojiSizeOf("👍".repeat(10)))
        assertEquals(EmojiSize.Ordinary, emojiSizeOf("👍".repeat(11)))
        assertEquals(EmojiBox(56, 48), EmojiSize.VeryLarge.box())
        assertEquals(EmojiBox(40, 32), EmojiSize.Large.box())
        assertNull(EmojiSize.Ordinary.box())
    }

    @Test
    fun `the code of an emoji is its code points in hex joined by an underscore`() {
        assertEquals("1f44d", emojiCode("👍"))
        assertEquals("1f44d_1f3fd", emojiCode("👍🏽"))
        assertEquals("2764_fe0f", emojiCode("❤️"))
    }

    @Test
    fun `an emoji is found as typed, without its selector, or with one at the end`() {
        assertEquals(listOf("2764_fe0f", "2764"), emojiCandidates("❤️").let { it.take(2) })
        val index = mapOf("2764_fe0f" to 1000, "1f44d" to 792, "1f573_fe0f" to 500)
        assertEquals("2764_fe0f", emojiAnimationName("❤️", index))
        assertEquals("2764_fe0f", emojiAnimationName("❤", index))
        assertEquals("1f44d", emojiAnimationName("👍", index))
        assertEquals("1f573_fe0f", emojiAnimationName("🕳", index))
        assertNull(emojiAnimationName("🦄", index))
        assertNull(emojiAnimationName("👍🏽", index))
    }

    @Test
    fun `the files are asked of the instance's folder`() {
        assertEquals("/emoji-anim/1f44d.webp", emojiAnimationPath("1f44d"))
        assertEquals("/emoji-anim/", EMOJI_ANIM_BASE)
    }

    @Test
    fun `two turns and a little more`() {
        assertEquals(2, EMOJI_TURNS)
        assertEquals(792L * 2 + 120, emojiPlayMs(792))
    }

    @Test
    fun `the index keeps only positive numbers and an odd body is no animation at all`() {
        assertEquals(mapOf("1f44d" to 792, "1f389" to 1386), parseEmojiIndex("""{"1f44d":792,"1f389":1386,"bad":"x","zero":0,"neg":-5,"nul":null}"""))
        assertTrue(parseEmojiIndex("not json").isEmpty())
        assertTrue(parseEmojiIndex("[1,2]").isEmpty())
        assertTrue(parseEmojiIndex("").isEmpty())
        assertTrue(parseEmojiIndex(null).isEmpty())
    }

    @Test
    fun `nothing moves with the animator scale at 0 or in battery saver`() {
        assertTrue(motionAllowed(1f, false))
        assertTrue(motionAllowed(0.5f, false))
        assertFalse(motionAllowed(0f, false))
        assertFalse(motionAllowed(1f, true))
        assertFalse(motionAllowed(0f, true))
    }

    @Test
    fun `animated WebP needs Android 9`() {
        assertFalse(canDecodeAnimatedWebp(27))
        assertTrue(canDecodeAnimatedWebp(28))
        assertTrue(canDecodeAnimatedWebp(35))
    }

    @Test
    fun `the index is read once, kept, and asked again only after a while`() = kotlinx.coroutines.test.runTest {
        var now = 1_000L
        var reads = 0
        val cache = EmojiIndexCache(read = { reads++; """{"1f44d":792}""" }, now = { now })
        assertEquals(mapOf("1f44d" to 792), cache.get())
        assertEquals(mapOf("1f44d" to 792), cache.get())
        assertEquals(1, reads)
        now += EmojiIndexCache.FRESH_MS - 1
        cache.get()
        assertEquals(1, reads)
        now += 1
        cache.get()
        assertEquals(2, reads)
    }

    @Test
    fun `an older server or no network is no animation, asked again sooner`() = kotlinx.coroutines.test.runTest {
        var now = 1_000L
        var reads = 0
        var fail = true
        val cache = EmojiIndexCache(read = { reads++; if (fail) throw java.io.IOException("404") else """{"1f44d":792}""" }, now = { now })
        assertTrue(cache.get().isEmpty())
        assertTrue(cache.get().isEmpty())
        assertEquals(1, reads)
        fail = false
        // A network failure says nothing about the instance: asked again soon.
        now += EmojiIndexCache.RETRY_NETWORK_MS
        assertEquals(mapOf("1f44d" to 792), cache.get())
        assertEquals(2, reads)
    }

    @Test
    fun `a page answered with a 200 is no index, asked again after five minutes`() = kotlinx.coroutines.test.runTest {
        var now = 1_000L
        var reads = 0
        val cache = EmojiIndexCache(read = { reads++; "<html><body>login</body></html>" }, now = { now })
        assertTrue(cache.get().isEmpty())
        now += EmojiIndexCache.RETRY_MS - 1
        cache.get()
        assertEquals(1, reads)
        now += 1
        cache.get()
        assertEquals(2, reads)
    }

    @Test
    fun `a refused redirect or a 404 waits five minutes, an empty object is a valid index`() = kotlinx.coroutines.test.runTest {
        var now = 1_000L
        var reads = 0
        val refused = EmojiIndexCache(read = { reads++; throw io.selfhostr.plimail.core.network.RedirectRefusedException() }, now = { now })
        refused.get()
        now += EmojiIndexCache.RETRY_NETWORK_MS
        refused.get()
        assertEquals(1, reads)
        val empty = EmojiIndexCache(read = { "{}" }, now = { now })
        assertTrue(empty.get().isEmpty())
        assertNull(parseEmojiIndexOrNull("<html>"))
        assertEquals(emptyMap<String, Int>(), parseEmojiIndexOrNull("{}"))
    }

    @Test
    fun `an answer that comes after a reset is the old account's and is dropped`() = kotlinx.coroutines.test.runTest {
        lateinit var cache: EmojiIndexCache
        var reads = 0
        cache = EmojiIndexCache(read = { reads++; cache.reset(); """{"1f44d":792}""" })
        assertTrue(cache.get().isEmpty())
        // Not remembered either: the next read asks again.
        cache.get()
        assertEquals(2, reads)
    }

    @Test
    fun `only a real WebP is a file`() {
        val webp = "RIFF".toByteArray() + byteArrayOf(1, 2, 3, 4) + "WEBPVP8 ".toByteArray()
        assertTrue(looksLikeWebp(webp))
        assertFalse(looksLikeWebp("<!doctype html><html>".toByteArray()))
        assertFalse(looksLikeWebp(ByteArray(0)))
    }
}
