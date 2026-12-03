package io.selfhostr.plimail.feature.settings

/**
 * Signatures are HTML on the server (the web edits them with formatting and images). The phone edits plain
 * text: a signature made only of text, line breaks and paragraphs converts both ways without loss; anything
 * else (bold, links, images, tables) is shown as text and must be changed on the web.
 */
internal object SignatureText {
    private val plainTags = Regex("""</?(?:br|p|div|span)(?:\s[^>]*)?/?>""", RegexOption.IGNORE_CASE)
    private val anyTag = Regex("""<[^>]*>""")
    private val attributes = Regex("""<(?:p|div|span)\s""", RegexOption.IGNORE_CASE)

    /** True when [toHtml] of [toText] gives back the same signature: no tag besides `br`, `p`, `div`, `span` without attributes. */
    fun isPlain(html: String): Boolean = !attributes.containsMatchIn(html) && !anyTag.containsMatchIn(html.replace(plainTags, ""))

    fun toText(html: String): String = html
        // Line breaks in the source are not breaks in HTML; the tags below make them.
        .replace(Regex("[\r\n]+"), "")
        // `<div><br></div>`, the web editor's empty line.
        .replace(Regex("""<(div|p)>\s*<br\s*/?>\s*</\1>""", RegexOption.IGNORE_CASE), "\n")
        .replace(Regex("""<br\s*/?>""", RegexOption.IGNORE_CASE), "\n")
        .replace(Regex("""</(?:p|div)>""", RegexOption.IGNORE_CASE), "\n")
        .replace(anyTag, "")
        .let(::decodeEntities)
        .trimEnd('\n')

    /** Each line becomes a `<div>` (the web editor's own shape), an empty line `<div><br></div>`. */
    fun toHtml(text: String): String = text.trimEnd().lines().joinToString("") { line ->
        if (line.isBlank()) "<div><br></div>" else "<div>${escape(line)}</div>"
    }

    private fun escape(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    private fun decodeEntities(s: String) = s
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}
