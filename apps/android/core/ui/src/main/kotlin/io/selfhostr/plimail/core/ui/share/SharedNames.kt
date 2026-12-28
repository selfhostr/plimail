package io.selfhostr.plimail.core.ui.share

/** What a shared file is called and what it is: both come from another app, so neither is taken as given. */
object SharedNames {
    const val MAX_NAME = 120
    const val BINARY = "application/octet-stream"

    /** How many first bytes [type] looks at. */
    const val HEAD = 16

    private val HIDDEN = setOf(CharCategory.FORMAT, CharCategory.LINE_SEPARATOR, CharCategory.PARAGRAPH_SEPARATOR)
    private val TYPE = Regex("^[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*$")

    /** The types [sniff] knows: a file declared as one of them that does not start like it is not that. */
    private val SNIFFED = setOf("image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "application/pdf")

    /**
     * [raw] as a plain file name: no folder, no control or direction-changing character (which can disguise an
     * extension), no leading dot, at most [MAX_NAME] characters with the extension kept.
     */
    fun clean(raw: String?): String {
        val flat = raw.orEmpty().replace('\\', '/').trimEnd('/').substringAfterLast('/')
            .filterNot { it.isISOControl() || it.category in HIDDEN }.paired()
            .trim().trimStart('.').trim()
        if (flat.isEmpty()) return "fichier"
        if (flat.length <= MAX_NAME) return flat
        val extension = flat.substringAfterLast('.', "").takeIf { it.length in 1..12 }?.let { ".$it" }.orEmpty()
        return cut(flat, MAX_NAME - extension.length) + extension
    }

    /** Without the halves of a broken pair, which no header can carry; whole pairs (emoji) stay. */
    private fun String.paired(): String = buildString {
        var i = 0
        while (i < this@paired.length) {
            val c = this@paired[i]
            if (c.isHighSurrogate() && i + 1 < this@paired.length && this@paired[i + 1].isLowSurrogate()) {
                append(c).append(this@paired[i + 1])
                i += 2
            } else {
                if (!c.isSurrogate()) append(c)
                i++
            }
        }
    }

    private fun cut(text: String, length: Int): String =
        text.take(length).let { if (it.isNotEmpty() && it.last().isHighSurrogate()) it.dropLast(1) else it }

    /** The type of a file from its first bytes: what they say, else [declared] when it is a plain type they do not contradict. */
    fun type(head: ByteArray, declared: String?): String {
        sniff(head)?.let { return it }
        val said = declared?.substringBefore(';')?.trim()?.lowercase()?.takeIf { TYPE.matches(it) } ?: return BINARY
        return if (said in SNIFFED) BINARY else said
    }

    private fun sniff(head: ByteArray): String? {
        fun at(offset: Int, text: String) =
            head.size >= offset + text.length && text.indices.all { head[offset + it] == text[it].code.toByte() }
        return when {
            head.size >= 4 && head[0] == 0x89.toByte() && at(1, "PNG") -> "image/png"
            head.size >= 3 && head[0] == 0xFF.toByte() && head[1] == 0xD8.toByte() && head[2] == 0xFF.toByte() -> "image/jpeg"
            at(0, "GIF87a") || at(0, "GIF89a") -> "image/gif"
            at(0, "RIFF") && at(8, "WEBP") -> "image/webp"
            at(0, "%PDF-") -> "application/pdf"
            else -> null
        }
    }

    /** The one web link [text] is, or null: `http` and `https` only, anything else stays plain text. */
    fun link(text: String): String? =
        text.trim().takeIf { t -> t.none(Char::isWhitespace) && LINK.containsMatchIn(t) }

    private val LINK = Regex("^https?://[^/?#]", RegexOption.IGNORE_CASE)
}
