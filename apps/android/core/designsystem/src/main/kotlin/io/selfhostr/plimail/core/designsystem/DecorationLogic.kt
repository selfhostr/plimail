package io.selfhostr.plimail.core.designsystem

import java.net.URLEncoder

// The decoration a member wears around their photo (specs/api/chat-decorations.md), as the web draws it
// (apps/web/src/screens/chat/decorations/Decoration.tsx and .module.css). Everything here is pure: no Compose, no
// Android, so that the rules are tested on the JVM. `Decorations.kt` draws.

/** The fifteen, in the order the picker shows them. An id outside this list is ignored, never drawn. */
val DECORATION_IDS: List<String> = listOf(
    "cuivre", "argent", "or", "emeraude", "amethyste", "diamant", "ocean", "foudre",
    "inferno", "phenix", "cyber", "samourai", "faucheuse", "cosmos", "mythique",
)

/** Below this diameter (dp) a frame is a smudge: none is drawn. */
const val DECORATION_MIN_SIZE = 24

/**
 * How far a frame may go sideways from the centre of the photo, as a share of the photo's diameter: what a place keeps free
 * around an avatar for the frame to be whole and over no text. A wider ring is drawn smaller, over the edge of the photo.
 */
const val DECORATION_REACH = 1.05f

/** The hole of a ring as a share of the image's width when none is measured. */
const val DECORATION_DEFAULT_HOLE = 0.41f

/** The 480 px image is used from this size (dp) of the decoration; under it the 128 px one. */
private const val BIG_FROM = 64

/** The hole of each ring as a share of the image's width, measured on the real images (the web's `RING_HOLE`). */
private val RING_HOLE: Map<String, Float> = mapOf(
    "amethyste" to 0.35f, "cuivre" to 0.43f, "cyber" to 0.34f, "emeraude" to 0.43f,
    "faucheuse" to 0.38f, "inferno" to 0.38f, "ocean" to 0.31f, "phenix" to 0.43f,
)

/** How far each ring is drawn sideways from its centre, in radii of its hole, measured on the real images. */
private val RING_WIDTH: Map<String, Float> = mapOf(
    "amethyste" to 2.28f, "argent" to 2.17f, "cosmos" to 2.21f, "cuivre" to 1.78f, "cyber" to 2.80f,
    "diamant" to 2.21f, "emeraude" to 1.67f, "faucheuse" to 2.18f, "foudre" to 1.79f, "inferno" to 2.14f,
    "mythique" to 1.91f, "ocean" to 2.47f, "or" to 2.44f, "phenix" to 1.96f, "samourai" to 2.40f,
)

fun ringHole(id: String): Float = RING_HOLE[id] ?: DECORATION_DEFAULT_HOLE

/** Whether an avatar of [sizeDp] gets a frame at all. */
fun showsDecoration(sizeDp: Float): Boolean = sizeDp >= DECORATION_MIN_SIZE

/**
 * The diameter (dp) the image is drawn at around a photo of [sizeDp]: its hole is the photo, which keeps its size and its
 * place, unless the ring would then go further than [DECORATION_REACH].
 */
fun decorationDiameter(sizeDp: Float, id: String): Float {
    val reach = RING_WIDTH[id] ?: (1f / ringHole(id))
    return sizeDp / ringHole(id) * minOf(1f, 2 * DECORATION_REACH / reach)
}

/** The 480 px image (true) or the small one: the web's rule, which measures with the default hole. */
fun usesBigImage(sizeDp: Float): Boolean = sizeDp / DECORATION_DEFAULT_HOLE >= BIG_FROM

fun decorationFile(id: String, big: Boolean): String = "$id${if (big) "" else "-small"}.webp"

/** The server path of an image, the version in its URL as the web does (the files are cached for a year). */
fun decorationPath(id: String, big: Boolean, version: String): String =
    "/api/chat/decorations/images/${decorationFile(id, big)}?v=${URLEncoder.encode(version, "UTF-8").replace("+", "%20")}"

/** One line of `chat.decorationDirectory`. */
data class DecorationEntry(val userId: String, val decoration: String)

/**
 * Who wears which decoration, read from the directory: [version] goes in the images' URLs. A book with no version
 * (not loaded, the feature absent) answers null to everything. Only members are looked up, by their id: the decoration
 * shows in the Messagerie and nowhere else (never beside a mail's sender, whose address anybody can write).
 */
class DecorationBook(
    val version: String?,
    private val byUser: Map<String, String>,
) {
    /** The decoration of a member (an id, in any case), or null. */
    fun ofUser(userId: String?): String? = if (version == null || userId.isNullOrBlank()) null else byUser[userId.lowercase()]

    companion object {
        val EMPTY = DecorationBook(null, emptyMap())

        /** Entries with an unknown decoration are left out, so that an id of a newer server draws nothing. */
        fun of(version: String?, entries: List<DecorationEntry>): DecorationBook {
            if (version == null) return EMPTY
            return DecorationBook(version, entries.filter { it.decoration in DECORATION_IDS }.associate { it.userId.lowercase() to it.decoration })
        }
    }
}

/** The decoration to draw for a member, or null (also when the avatar is too small for a frame). */
fun decorationFor(book: DecorationBook, userId: String?, sizeDp: Float): String? =
    if (!showsDecoration(sizeDp)) null else book.ofUser(userId)

// Animated decorations (specs/api/chat-decorations.md): `<id>-anim.webp` (400 px) and `<id>-anim-small.webp` (160 px).

/** The most bytes of an animated decoration the app reads (the server's limit is 2 MB, with some room). */
const val DECORATION_ANIM_MAX_BYTES = 3L * 1024 * 1024

/** The largest side (px) and the most pixels of the canvas of an animated decoration: the server's are 400 px. */
const val DECORATION_ANIM_MAX_SIDE = 1024
const val DECORATION_ANIM_MAX_PIXELS = 1_000_000L

fun decorationAnimFile(id: String, big: Boolean): String = "$id-anim${if (big) "" else "-small"}.webp"

/** The server path of an animated image, versioned in its URL like the still ones. */
fun decorationAnimPath(id: String, big: Boolean, version: String): String =
    "/api/chat/decorations/images/${decorationAnimFile(id, big)}?v=${URLEncoder.encode(version, "UTF-8").replace("+", "%20")}"

/**
 * Whether a decoration may move now: never when the phone's animations are off (animator duration scale 0, "Remove
 * animations") or in battery saver. Read at each play, not once.
 */
fun decorationMayMove(animatorScale: Float, powerSave: Boolean): Boolean = animatorScale > 0f && !powerSave

/** Animated drawables exist from Android 9. */
fun canPlayDecoration(sdk: Int): Boolean = sdk >= 28

/**
 * The canvas of a WebP read from its header only (the `VP8X` chunk: sizes minus one, 24 bits each), or null when the
 * bytes are no extended WebP. An animated WebP is always extended, so null also refuses a still file posing as one.
 */
fun webpCanvas(data: ByteArray): Pair<Int, Int>? {
    if (data.size < 30) return null
    fun tag(at: Int, s: String) = s.indices.all { data[at + it] == s[it].code.toByte() }
    if (!tag(0, "RIFF") || !tag(8, "WEBP") || !tag(12, "VP8X")) return null
    fun u24(at: Int) = (data[at].toInt() and 0xFF) or ((data[at + 1].toInt() and 0xFF) shl 8) or ((data[at + 2].toInt() and 0xFF) shl 16)
    return (u24(24) + 1) to (u24(27) + 1)
}

/** The animation flag of the `VP8X` chunk (bit 1 of its flags byte). */
fun webpIsAnimated(data: ByteArray): Boolean = webpCanvas(data) != null && (data[20].toInt() and 0x02) != 0

/** Whether an animated decoration may be decoded: an animated file of a small canvas, a small one in bytes. */
fun decorationAnimAccepted(data: ByteArray): Boolean {
    if (data.size > DECORATION_ANIM_MAX_BYTES) return false
    val (w, h) = webpCanvas(data) ?: return false
    return webpIsAnimated(data) && w <= DECORATION_ANIM_MAX_SIDE && h <= DECORATION_ANIM_MAX_SIDE && w.toLong() * h <= DECORATION_ANIM_MAX_PIXELS
}

/** Who plays now: one animation at a time in the app; the one before is told to end when another begins. */
class OnePlay {
    private var current: Any? = null
    private var release: (() -> Unit)? = null

    /** [owner] begins; the previous owner's [release] runs first. */
    @Synchronized
    fun begin(owner: Any, onRelease: () -> Unit) {
        val before = release
        current = owner
        release = onRelease
        before?.invoke()
    }

    /** [owner] is done (its release is not called); a no-op when another has taken over. */
    @Synchronized
    fun end(owner: Any) {
        if (current === owner) {
            current = null
            release = null
        }
    }

    val busy: Boolean @Synchronized get() = current != null
}

/** The canvases of the two animated files (px): the large one and the small one. */
const val DECORATION_ANIM_BIG_PX = 400
const val DECORATION_ANIM_SMALL_PX = 160

/**
 * Which animated file serves a ring drawn [px] wide (true: the 400 px one, false: the 160 px one), or null when the ring is
 * larger than the largest file: nothing is drawn larger than its file, so the animation is left out and the still ring stays.
 */
fun decorationAnimBig(px: Int): Boolean? = when {
    px <= 0 || px > DECORATION_ANIM_BIG_PX -> null
    px > DECORATION_ANIM_SMALL_PX -> true
    else -> false
}
