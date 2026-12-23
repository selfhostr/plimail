package io.selfhostr.plimail.feature.chat

/** How big a message is drawn: 1 to 3 emoji very large, 4 to 10 large, anything else as ordinary text. */
enum class EmojiSize { Ordinary, Large, VeryLarge }

/**
 * Number of emoji of [text] when it holds nothing but emoji and spaces, else 0 (also for an empty text).
 * One grapheme counts for one: a skin tone, a ZWJ family, a flag, a keycap or a tag flag is a single emoji.
 * A plain digit, #, *, (c), (tm) or any text-style symbol without U+FE0F is not an emoji.
 * It reads code points itself: java.text.BreakIterator and the system's ICU do not know recent emoji on API 26.
 */
fun emojiOnlyCount(text: String): Int = emojiGlyphs(text).size

/** The emoji of [text], one string each, when it holds nothing but emoji and spaces; empty otherwise (also for an empty text). */
fun emojiGlyphs(text: String): List<String> {
    if (text.isEmpty() || text.length > MAX_SCAN) return emptyList()
    var i = 0
    val glyphs = ArrayList<String>()
    while (i < text.length) {
        val cp = text.codePointAt(i)
        if (isBlank(cp)) {
            i += Character.charCount(cp)
            continue
        }
        val end = clusterEnd(text, i)
        if (end <= i) return emptyList()
        glyphs += text.substring(i, end)
        i = end
    }
    return glyphs
}

/** The size class of [text]: [EmojiSize.Ordinary] unless it is only emoji and spaces, 1 to 10 of them. */
fun emojiSizeOf(text: String): EmojiSize = when (emojiOnlyCount(text)) {
    in 1..3 -> EmojiSize.VeryLarge
    in 4..10 -> EmojiSize.Large
    else -> EmojiSize.Ordinary
}

private const val MAX_SCAN = 400
private const val ZWJ = 0x200D
private const val VS16 = 0xFE0F
private const val KEYCAP = 0x20E3

private fun isBlank(cp: Int) = Character.isWhitespace(cp) || Character.isSpaceChar(cp)

private fun isRegional(cp: Int) = cp in 0x1F1E6..0x1F1FF
private fun isSkin(cp: Int) = cp in 0x1F3FB..0x1F3FF
private fun isTag(cp: Int) = cp in 0xE0020..0xE007F

/** Emoji drawn as a picture by default: no U+FE0F needed after them. */
private fun isDefaultEmoji(cp: Int): Boolean = when {
    cp in 0x1F300..0x1FAFF -> !isRegional(cp)
    cp in 0x1F000..0x1F2FF -> cp in DEFAULT_SMP
    else -> DEFAULT_BMP.any { cp in it }
}

/** Symbols drawn as text unless U+FE0F follows (the copyright sign, the trade mark, the arrows, the hearts...). */
private fun isTextStyle(cp: Int): Boolean = TEXT_BMP.any { cp in it }

private val DEFAULT_SMP: Set<Int> = setOf(
    0x1F004, 0x1F0CF, 0x1F18E, 0x1F201, 0x1F21A, 0x1F22F,
) + (0x1F191..0x1F19A) + (0x1F232..0x1F236) + (0x1F238..0x1F23A) + (0x1F250..0x1F251)

private val DEFAULT_BMP: List<IntRange> = listOf(
    0x231A..0x231B, 0x23E9..0x23EC, 0x23F0..0x23F0, 0x23F3..0x23F3, 0x25FD..0x25FE, 0x2614..0x2615,
    0x2648..0x2653, 0x267F..0x267F, 0x2693..0x2693, 0x26A1..0x26A1, 0x26AA..0x26AB, 0x26BD..0x26BE,
    0x26C4..0x26C5, 0x26CE..0x26CE, 0x26D4..0x26D4, 0x26EA..0x26EA, 0x26F2..0x26F3, 0x26F5..0x26F5,
    0x26FA..0x26FA, 0x26FD..0x26FD, 0x2705..0x2705, 0x270A..0x270B, 0x2728..0x2728, 0x274C..0x274C,
    0x274E..0x274E, 0x2753..0x2755, 0x2757..0x2757, 0x2795..0x2797, 0x27B0..0x27B0, 0x27BF..0x27BF,
    0x2B1B..0x2B1C, 0x2B50..0x2B50, 0x2B55..0x2B55,
)

private val TEXT_BMP: List<IntRange> = listOf(
    0x00A9..0x00A9, 0x00AE..0x00AE, 0x203C..0x203C, 0x2049..0x2049, 0x2122..0x2122, 0x2139..0x2139,
    0x2194..0x2199, 0x21A9..0x21AA, 0x2328..0x2328, 0x23CF..0x23CF, 0x23ED..0x23EF, 0x23F1..0x23F2,
    0x23F8..0x23FA, 0x24C2..0x24C2, 0x25AA..0x25AB, 0x25B6..0x25B6, 0x25C0..0x25C0, 0x25FB..0x25FC,
    0x2600..0x2604, 0x260E..0x260E, 0x2611..0x2611, 0x2618..0x2618, 0x261D..0x261D, 0x2620..0x2620,
    0x2622..0x2623, 0x2626..0x2626, 0x262A..0x262A, 0x262E..0x262F, 0x2638..0x263A, 0x2640..0x2640,
    0x2642..0x2642, 0x265F..0x2660, 0x2663..0x2663, 0x2665..0x2666, 0x2668..0x2668, 0x267B..0x267B,
    0x267E..0x267E, 0x2692..0x2692, 0x2694..0x2697, 0x2699..0x2699, 0x269B..0x269C, 0x26A0..0x26A0,
    0x26A7..0x26A7, 0x26B0..0x26B1, 0x26C8..0x26C8, 0x26CF..0x26CF, 0x26D1..0x26D1, 0x26D3..0x26D3,
    0x26E9..0x26E9, 0x26F0..0x26F1, 0x26F4..0x26F4, 0x26F7..0x26F9, 0x2702..0x2702, 0x2708..0x2709,
    0x270C..0x270D, 0x270F..0x270F, 0x2712..0x2712, 0x2714..0x2714, 0x2716..0x2716, 0x271D..0x271D,
    0x2721..0x2721, 0x2733..0x2734, 0x2744..0x2744, 0x2747..0x2747, 0x2763..0x2764, 0x27A1..0x27A1,
    0x2934..0x2935, 0x2B05..0x2B07, 0x3030..0x3030, 0x303D..0x303D, 0x3297..0x3297, 0x3299..0x3299,
)

/** One emoji base: a picture emoji, or a text-style symbol that is followed by U+FE0F (or [lenient], after a ZWJ). */
private fun baseEnd(text: String, at: Int, lenient: Boolean): Int {
    if (at >= text.length) return -1
    val cp = text.codePointAt(at)
    var next = at + Character.charCount(cp)
    val followedByVs16 = next < text.length && text.codePointAt(next) == VS16
    when {
        isSkin(cp) -> Unit
        isDefaultEmoji(cp) -> Unit
        isTextStyle(cp) -> if (!followedByVs16 && !lenient) return -1
        else -> return -1
    }
    if (followedByVs16) next++
    if (next < text.length && isSkin(text.codePointAt(next))) next += 2
    // A tag sequence closes the flags of England, Scotland and Wales.
    while (next < text.length && isTag(text.codePointAt(next))) next += 2
    return next
}

/** End of the grapheme that starts at [start], or -1 when it is not an emoji. */
private fun clusterEnd(text: String, start: Int): Int {
    val first = text.codePointAt(start)
    var i = start + Character.charCount(first)
    if (isRegional(first)) {
        if (i < text.length && isRegional(text.codePointAt(i))) return i + 2
        return -1
    }
    // A keycap: a digit, # or * then an optional U+FE0F then U+20E3. The bare character is plain text.
    if (first == '#'.code || first == '*'.code || first in '0'.code..'9'.code) {
        if (i < text.length && text.codePointAt(i) == VS16) i++
        return if (i < text.length && text.codePointAt(i) == KEYCAP) i + 1 else -1
    }
    var end = baseEnd(text, start, lenient = false)
    if (end < 0) return -1
    while (end < text.length && text.codePointAt(end) == ZWJ) {
        val after = baseEnd(text, end + 1, lenient = true)
        if (after < 0) break
        end = after
    }
    return end
}
