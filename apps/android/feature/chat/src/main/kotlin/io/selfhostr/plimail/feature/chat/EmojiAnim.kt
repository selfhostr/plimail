package io.selfhostr.plimail.feature.chat

import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.intOrNull

// The animated emoji of an emoji-only message, as the web plays them (apps/web/src/emoji/animated.ts and BigEmoji.tsx).
//
// Animated Noto Emoji, Copyright Google LLC, https://googlefonts.github.io/noto-emoji-animation/, licensed under
// Creative Commons Attribution 4.0 International (CC BY 4.0). Their notice (apps/web/emoji-anim/NOTICE.txt, which the
// instance serves next to the files as /emoji-anim/NOTICE.txt) says: "Changes: each emoji was scaled down to 80 x 80
// pixels, reduced to at most 24 frames, re-encoded as an animated WebP that plays twice and stops, and named by its
// code point. [...] It is used for emoji sent alone in a message and appears only when the emoji arrives or is clicked."
// The app embeds none of the files and fetches them from the instance only, so the notice travels with them; it plays them
// as the notice says: only for an emoji alone in a message, when it arrives or is touched, twice, unchanged. Everything
// here is pure, so that the rules are tested on the JVM.

/** The files are made to play this many turns and stop on the last frame (the web's `TURNS`). */
internal const val EMOJI_TURNS = 2

/** The instance's folder of animated emoji, from the site root. */
internal const val EMOJI_ANIM_BASE = "/emoji-anim/"

/** The extra time (ms) after the turns before the still emoji comes back (the web's `+ 120`). */
private const val EMOJI_TAIL_MS = 120L

/** `1f44d_1f3fd` for a thumbs up with a skin tone: the name of an emoji's file, with its `fe0f` as Noto writes it. */
internal fun emojiCode(glyph: String): String = buildList {
    var i = 0
    while (i < glyph.length) {
        val cp = glyph.codePointAt(i)
        add(cp.toString(16))
        i += Character.charCount(cp)
    }
}.joinToString("_")

/** The names a glyph may have in the index: as typed, without the emoji selector, with one at the end. */
internal fun emojiCandidates(glyph: String): List<String> {
    val code = emojiCode(glyph)
    val bare = code.replace("_fe0f", "")
    return listOf(code, bare, "${bare}_fe0f").distinct()
}

/** The file name (without extension) of [glyph] in [index], or null when the instance has no animation for it. */
internal fun emojiAnimationName(glyph: String, index: Map<String, Int>): String? = emojiCandidates(glyph).firstOrNull { it in index }

/** The path of an animation on the instance. */
internal fun emojiAnimationPath(name: String): String = "$EMOJI_ANIM_BASE$name.webp"

/** How long (ms) an animation of [turnMs] per turn lasts, the web's `ms * TURNS + 120`. */
internal fun emojiPlayMs(turnMs: Int): Long = turnMs.toLong() * EMOJI_TURNS + EMOJI_TAIL_MS

/**
 * `index.json`: `{ "<code>": <ms of one turn> }`. An entry that is not a positive number is dropped, any other body is
 * an empty index (no animation), so that an older or odd server only leaves the still emoji.
 */
internal fun parseEmojiIndex(body: String?): Map<String, Int> {
    if (body.isNullOrBlank()) return emptyMap()
    val root = runCatching { Json.parseToJsonElement(body) as? JsonObject }.getOrNull() ?: return emptyMap()
    return root.mapNotNull { (key, value) ->
        val ms = (value as? JsonPrimitive)?.intOrNull
        if (ms != null && ms > 0 && key.isNotBlank()) key to ms else null
    }.toMap()
}

/**
 * Whether anything may move: the system's animator scale is not 0 and the battery saver is off. False means the still
 * emoji, with nothing played on arrival or touch.
 */
internal fun motionAllowed(animatorScale: Float, powerSave: Boolean): Boolean = animatorScale > 0f && !powerSave

/** Whether the picture can be an animated WebP here: ImageDecoder is Android 9 (API 28). */
internal fun canDecodeAnimatedWebp(sdk: Int): Boolean = sdk >= 28

/** The sizes of the web's `BigEmoji.module.css`: the box and the glyph of an emoji alone (dp), 1 to 3 or 4 to 10. */
internal data class EmojiBox(val boxDp: Int, val fontDp: Int)

internal fun EmojiSize.box(): EmojiBox? = when (this) {
    EmojiSize.VeryLarge -> EmojiBox(56, 48)
    EmojiSize.Large -> EmojiBox(40, 32)
    EmojiSize.Ordinary -> null
}

/** The body of `index.json` when it is a JSON object (an empty one is an instance with no animation), else null (a page, a login, junk). */
internal fun parseEmojiIndexOrNull(body: String?): Map<String, Int>? {
    if (body.isNullOrBlank()) return null
    if (runCatching { Json.parseToJsonElement(body) as? JsonObject }.getOrNull() == null) return null
    return parseEmojiIndex(body)
}

/** An animated WebP starts with `RIFF`, four bytes of size, then `WEBP`: a page or a login answered with a 200 is not one. */
internal fun looksLikeWebp(data: ByteArray): Boolean =
    data.size > 12 && data[0] == 'R'.code.toByte() && data[1] == 'I'.code.toByte() && data[2] == 'F'.code.toByte() && data[3] == 'F'.code.toByte() &&
        data[8] == 'W'.code.toByte() && data[9] == 'E'.code.toByte() && data[10] == 'B'.code.toByte() && data[11] == 'P'.code.toByte()

/**
 * The instance's `index.json`, read through [read] (the body, or an exception) and kept: for [FRESH_MS] after a read.
 * A failure is an empty index, asked again after [RETRY_MS] when the instance answered wrongly (no such file, a page, a
 * refused redirect) and after [RETRY_NETWORK_MS] when the network failed, which says nothing about the instance.
 * [reset] (another account or server) drops what is known, and an answer still on its way is dropped.
 */
internal class EmojiIndexCache(private val read: suspend () -> String, private val now: () -> Long = System::currentTimeMillis) {
    private val lock = kotlinx.coroutines.sync.Mutex()
    private var index: Map<String, Int> = emptyMap()
    private var readAt = 0L
    private var wait = 0L

    @Volatile
    private var generation = 0

    fun reset() {
        generation++
        index = emptyMap()
        readAt = 0L
    }

    suspend fun get(): Map<String, Int> = lock.withLock {
        val at = now()
        if (readAt == 0L || at - readAt >= wait) {
            val mine = generation
            readAt = at
            var next: Map<String, Int> = emptyMap()
            try {
                next = parseEmojiIndexOrNull(read()) ?: throw IllegalStateException("not an index")
                wait = FRESH_MS
            } catch (e: kotlinx.coroutines.CancellationException) {
                readAt = 0L
                throw e
            } catch (_: io.selfhostr.plimail.core.network.RedirectRefusedException) {
                wait = RETRY_MS
            } catch (_: java.io.IOException) {
                wait = RETRY_NETWORK_MS
            } catch (_: Exception) {
                wait = RETRY_MS
            }
            if (mine != generation) {
                readAt = 0L
                return@withLock emptyMap()
            }
            index = next
        }
        index
    }

    companion object {
        const val FRESH_MS = 30 * 60_000L
        const val RETRY_MS = 5 * 60_000L
        const val RETRY_NETWORK_MS = 30_000L
    }
}
