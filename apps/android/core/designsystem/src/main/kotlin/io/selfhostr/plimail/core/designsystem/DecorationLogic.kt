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

/** The share of the avatar's box the photo keeps when it is decorated; the frame takes the room around it. */
const val DECORATION_PHOTO_SHARE = 0.75f

/** The hole of a ring as a share of the image's width when none is measured. */
const val DECORATION_DEFAULT_HOLE = 0.41f

/** The 480 px image is used from this size (dp) of the decoration; under it the 128 px one. */
private const val BIG_FROM = 64

/** The hole of each ring as a share of the image's width, measured on the real images (the web's `RING_HOLE`). */
private val RING_HOLE: Map<String, Float> = mapOf(
    "amethyste" to 0.35f, "cuivre" to 0.43f, "cyber" to 0.34f, "emeraude" to 0.43f,
    "faucheuse" to 0.38f, "inferno" to 0.38f, "ocean" to 0.31f, "phenix" to 0.43f,
)

fun ringHole(id: String): Float = RING_HOLE[id] ?: DECORATION_DEFAULT_HOLE

/** Whether an avatar of [sizeDp] gets a frame at all. */
fun showsDecoration(sizeDp: Float): Boolean = sizeDp >= DECORATION_MIN_SIZE

/** The diameter (dp) the image is drawn at for an avatar box of [sizeDp]: the photo's share of the box over the hole. */
fun decorationDiameter(sizeDp: Float, id: String, share: Float = DECORATION_PHOTO_SHARE): Float =
    sizeDp * share / ringHole(id)

/** The 480 px image (true) or the small one: the web's rule, which measures with the default hole. */
fun usesBigImage(sizeDp: Float, share: Float = DECORATION_PHOTO_SHARE): Boolean =
    sizeDp * share / DECORATION_DEFAULT_HOLE >= BIG_FROM

/** How far (dp) the status dot moves in, so that it sits on the corner of the shrunk photo and not of the box. */
fun statusDotInset(sizeDp: Float, share: Float = DECORATION_PHOTO_SHARE): Float = sizeDp * (1f - share) / 2f

fun decorationFile(id: String, big: Boolean): String = "$id${if (big) "" else "-small"}.webp"

/** The server path of an image, the version in its URL as the web does (the files are cached for a year). */
fun decorationPath(id: String, big: Boolean, version: String): String =
    "/api/chat/decorations/images/${decorationFile(id, big)}?v=${URLEncoder.encode(version, "UTF-8").replace("+", "%20")}"

/** The comparable form of a mail address: trimmed, lower case (the server stores its normalized form). */
fun decorationAddressKey(address: String): String = address.trim().lowercase()

/** One line of `chat.decorationDirectory`. */
data class DecorationEntry(val userId: String, val address: String?, val decoration: String)

/**
 * Who wears which decoration, read from the directory: [version] goes in the images' URLs. A book with no version
 * (not loaded, the feature absent) answers null to everything.
 */
class DecorationBook(
    val version: String?,
    private val byUser: Map<String, String>,
    private val byAddress: Map<String, String>,
) {
    /** The decoration of a member (an id, in any case), or null. */
    fun ofUser(userId: String?): String? = if (version == null || userId.isNullOrBlank()) null else byUser[userId.lowercase()]

    /** The decoration of the person behind a mail address, or null. */
    fun ofAddress(address: String?): String? =
        if (version == null || address.isNullOrBlank()) null else byAddress[decorationAddressKey(address)]

    /** A member's id first, the address when there is no id. */
    fun of(userId: String?, address: String?): String? = if (!userId.isNullOrBlank()) ofUser(userId) else ofAddress(address)

    companion object {
        val EMPTY = DecorationBook(null, emptyMap(), emptyMap())

        /** Entries with an unknown decoration are left out, so that an id of a newer server draws nothing. */
        fun of(version: String?, entries: List<DecorationEntry>): DecorationBook {
            if (version == null) return EMPTY
            val known = entries.filter { it.decoration in DECORATION_IDS }
            return DecorationBook(
                version,
                known.associate { it.userId.lowercase() to it.decoration },
                known.mapNotNull { e -> e.address?.takeIf { it.isNotBlank() }?.let { decorationAddressKey(it) to e.decoration } }.toMap(),
            )
        }
    }
}

/**
 * The decoration to draw for a person, or null. [trusted] is false for a mail classed as junk or whose
 * authentication failed (a sender can be spoofed): nothing is drawn then.
 */
fun decorationFor(book: DecorationBook, userId: String?, address: String?, sizeDp: Float, trusted: Boolean = true): String? =
    if (!trusted || !showsDecoration(sizeDp)) null else book.of(userId, address)

// A mail's sender is whoever the headers say: a spoofed one must never look like a colleague. The web draws the frame
// beside every mail; the phone is stricter, as specs/api/chat-decorations.md asks: a frame beside a mail only when the
// message is known not to be junk AND its authentication is known to have passed. Anything unknown draws nothing.

/** The topmost `Authentication-Results` of the account's trusted server (`mail.getBody` `authentication`), each verdict as the server writes it. */
data class SenderAuth(val spf: String?, val dkim: String?, val dmarc: String?, val arc: String?)

private val AUTH_FAILED = setOf("fail", "softfail", "permerror")

/** The web's `authSummary`: true only for a DMARC pass; a fail (even relayed), a doubtful result or none is not a pass. */
fun senderAuthPassed(auth: SenderAuth?): Boolean = auth?.dmarc == "pass"

/** True when [auth] is a known failure (DMARC fail, or SPF and DKIM both failed), for the tests and the notices. */
fun senderAuthFailed(auth: SenderAuth?): Boolean =
    auth != null && (auth.dmarc == "fail" || (auth.dkim in AUTH_FAILED && auth.spf in AUTH_FAILED))

/**
 * The junk folder by its name: true for it, false for another folder, null when the folder is not known (blank).
 * The names are those the reader already knows (`junk`, `spam`, `.junk`, `/junk`).
 */
fun isJunkFolder(folder: String?): Boolean? {
    val f = folder?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: return null
    return f == "junk" || f == "spam" || f.endsWith(".junk") || f.endsWith("/junk") || f.endsWith(".spam") || f.endsWith("/spam")
}

/** A frame beside a mail's sender: only when [inJunk] is false and [auth] passed; unknown ([inJunk] null, [auth] null) is no. */
fun mayShowSenderDecoration(inJunk: Boolean?, auth: SenderAuth?): Boolean = inJunk == false && senderAuthPassed(auth)
