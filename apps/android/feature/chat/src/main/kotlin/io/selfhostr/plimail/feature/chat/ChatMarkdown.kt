package io.selfhostr.plimail.feature.chat

import java.net.URI

// The Markdown of the posts of a posts channel and of their replies (specs/api/chat.md#posts-channels): headings, bold,
// italic, strike, inline code, code blocks, lists, quotes, links and rules. A port of the web's parser
// (packages/contract/src/chatMarkdown.ts), rule for rule, so that the three clients draw the same thing. Pure, and bounded on
// hostile input: the text is cut, the nesting is at most MAX_DEPTH, a link is looked for in a short window. Raw HTML is
// text; links are http, https and mailto only.

internal sealed interface MdInline {
    data class Text(val text: String) : MdInline

    data class Code(val text: String) : MdInline

    data object Br : MdInline

    data class Strong(val children: List<MdInline>) : MdInline

    data class Em(val children: List<MdInline>) : MdInline

    data class Del(val children: List<MdInline>) : MdInline

    data class Link(val href: String, val children: List<MdInline>) : MdInline
}

internal sealed interface MdBlock {
    data class Paragraph(val children: List<MdInline>) : MdBlock

    data class Heading(val level: Int, val children: List<MdInline>) : MdBlock

    data class CodeBlock(val text: String, val lang: String) : MdBlock

    data class Quote(val children: List<MdBlock>) : MdBlock

    data class ListBlock(val ordered: Boolean, val items: List<List<MdBlock>>) : MdBlock

    data object Rule : MdBlock
}

internal object ChatMarkdown {
    private const val MAX_DEPTH = 6

    /** Twice what a post may hold (4000 characters): anything beyond is not parsed, so hostile input stays cheap (the work grows with the square of the length). */
    internal const val MAX_INPUT = 8_000
    private const val LINK_WINDOW = 2_100
    private val SAFE_SCHEMES = setOf("http", "https", "mailto")

    /** The link when [url] is an absolute http, https or mailto one; null for anything else. */
    fun safeHref(url: String): String? {
        val trimmed = url.trim()
        if (trimmed.isEmpty() || trimmed.length > 2000) return null
        return try {
            val u = URI(trimmed)
            val scheme = u.scheme?.lowercase() ?: return null
            if (scheme !in SAFE_SCHEMES) return null
            if (scheme == "mailto") {
                if (u.schemeSpecificPart.isNullOrBlank()) return null
            } else if (u.host.isNullOrEmpty()) {
                return null
            }
            trimmed
        } catch (_: Exception) {
            null
        }
    }

    private fun isAlnum(ch: Char?) = ch != null && ch.isLetterOrDigit()

    private fun isSpace(ch: Char?) = ch == null || ch.isWhitespace() || ch == ' ' || ch == '\uFEFF'

    /** The index of the closing run [mark] after [from] that follows a non-space and is not escaped, or -1. */
    private fun closing(text: String, mark: String, from: Int): Int {
        var i = from
        while (i < text.length) {
            val at = text.indexOf(mark, i)
            if (at < 0) return -1
            if (at > from && text[at - 1] != '\\' && !isSpace(text[at - 1])) {
                // A longer run (`***`) closes with its last characters: skip into it for a single mark.
                if (mark.length == 1 && text.getOrNull(at + 1) == mark[0]) {
                    i = at + 2
                    continue
                }
                // `***` closes a bold inside which an italic ends: the bold takes the last two marks.
                var end = at
                if (mark.length == 2) while (text.getOrNull(end + 2) == mark[0]) end += 1
                return end
            }
            i = at + 1
        }
        return -1
    }

    private val trailing = Regex("""[.,;:!?'")\]]+$""")
    private val link = Regex("""^\[([^\]\n]*)]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)""")
    private val bare = Regex("""^https?://[^\s<>]+""", RegexOption.IGNORE_CASE)
    private const val ESCAPABLE = "\\`*_{}[]()#+-.!~>|"

    fun parseInline(text: String, depth: Int = 0): List<MdInline> {
        val out = ArrayList<MdInline>()
        val buf = StringBuilder()
        fun flush() {
            if (buf.isNotEmpty()) out += MdInline.Text(buf.toString())
            buf.clear()
        }
        var i = 0
        while (i < text.length) {
            val ch = text[i]
            if (ch == '\\' && i + 1 < text.length && text[i + 1] in ESCAPABLE) {
                buf.append(text[i + 1])
                i += 2
                continue
            }
            if (ch == '\n') {
                flush()
                out += MdInline.Br
                i += 1
                continue
            }
            if (ch == '`') {
                var n = 1
                while (text.getOrNull(i + n) == '`') n += 1
                val mark = "`".repeat(n)
                val end = text.indexOf(mark, i + n)
                if (end > i + n) {
                    flush()
                    var code = text.substring(i + n, end)
                    if (code.length >= 2 && code.first() == ' ' && code.last() == ' ') code = code.substring(1, code.length - 1)
                    out += MdInline.Code(code)
                    i = end + n
                    continue
                }
                buf.append(mark)
                i += n
                continue
            }
            if (depth < MAX_DEPTH) {
                val pair = when {
                    ch == '*' && text.getOrNull(i + 1) == '*' -> "**"
                    ch == '~' && text.getOrNull(i + 1) == '~' -> "~~"
                    else -> null
                }
                if (pair != null && !isSpace(text.getOrNull(i + 2))) {
                    val end = closing(text, pair, i + 2)
                    if (end > 0) {
                        flush()
                        val inner = parseInline(text.substring(i + 2, end), depth + 1)
                        out += if (pair == "**") MdInline.Strong(inner) else MdInline.Del(inner)
                        i = end + 2
                        continue
                    }
                }
                if ((ch == '*' || ch == '_') && text.getOrNull(i + 1) != ch && !isSpace(text.getOrNull(i + 1))) {
                    val word = ch == '_' && isAlnum(text.getOrNull(i - 1))
                    val end = if (word) -1 else closing(text, ch.toString(), i + 1)
                    if (end > 0 && !(ch == '_' && isAlnum(text.getOrNull(end + 1)))) {
                        flush()
                        out += MdInline.Em(parseInline(text.substring(i + 1, end), depth + 1))
                        i = end + 1
                        continue
                    }
                }
                if (ch == '[') {
                    val window = text.substring(i, minOf(text.length, i + LINK_WINDOW))
                    val m = link.find(window)
                    if (m != null) {
                        flush()
                        val label = m.groupValues[1].ifEmpty { m.groupValues[2] }
                        val href = safeHref(m.groupValues[2])
                        // An unsafe link shows its label as text: nothing to click.
                        out += if (href != null) MdInline.Link(href, parseInline(label, depth + 1)) else MdInline.Text(label)
                        i += m.value.length
                        continue
                    }
                }
            }
            if ((ch == 'h' || ch == 'H') && !isAlnum(text.getOrNull(i - 1))) {
                val m = bare.find(text.substring(i, minOf(text.length, i + LINK_WINDOW)))
                if (m != null) {
                    val url = m.value.replace(trailing, "")
                    val href = safeHref(url)
                    if (href != null) {
                        flush()
                        out += MdInline.Link(href, listOf(MdInline.Text(url)))
                        i += url.length
                        continue
                    }
                }
            }
            buf.append(ch)
            i += 1
        }
        flush()
        return out
    }

    private val fence = Regex("""^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$""")
    private val heading = Regex("""^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$""")
    private val bullet = Regex("""^( {0,3})([-*+])[ \t]+(.*)$""")
    private val numbered = Regex("""^( {0,3})(\d{1,9})[.)][ \t]+(.*)$""")
    private val rule = Regex("""^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$""")
    private val quoteLine = Regex("""^ {0,3}>[ \t]?(.*)$""")
    private val indented = Regex("""^( {2,}|\t)\S""")
    private val indentCut = Regex("""^( {2,4}|\t)""")

    fun parseBlocks(input: String, depth: Int = 0): List<MdBlock> {
        val text = if (depth == 0 && input.length > MAX_INPUT) input.substring(0, MAX_INPUT) else input
        val lines = text.replace("\r\n", "\n").replace('\r', '\n').split('\n')
        val blocks = ArrayList<MdBlock>()
        var para = ArrayList<String>()
        fun endPara() {
            if (para.isNotEmpty()) blocks += MdBlock.Paragraph(parseInline(para.joinToString("\n").trim()))
            para = ArrayList()
        }
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            val f = fence.find(line)
            if (f != null) {
                endPara()
                val mark = f.groupValues[1]
                val body = ArrayList<String>()
                i += 1
                while (i < lines.size && !lines[i].trim().startsWith(mark)) {
                    body += lines[i]
                    i += 1
                }
                i += 1
                blocks += MdBlock.CodeBlock(body.joinToString("\n"), f.groupValues[2])
                continue
            }
            if (line.isBlank()) {
                endPara()
                i += 1
                continue
            }
            val h = heading.find(line)
            if (h != null) {
                endPara()
                blocks += MdBlock.Heading(h.groupValues[1].length, parseInline(h.groupValues[2]))
                i += 1
                continue
            }
            if (rule.containsMatchIn(line)) {
                endPara()
                blocks += MdBlock.Rule
                i += 1
                continue
            }
            if (quoteLine.containsMatchIn(line)) {
                endPara()
                val inner = ArrayList<String>()
                while (i < lines.size && quoteLine.containsMatchIn(lines[i])) {
                    inner += quoteLine.find(lines[i])!!.groupValues[1]
                    i += 1
                }
                blocks += MdBlock.Quote(if (depth < MAX_DEPTH) parseBlocks(inner.joinToString("\n"), depth + 1) else emptyList())
                continue
            }
            val item = bullet.find(line) ?: numbered.find(line)
            if (item != null) {
                endPara()
                val ordered = numbered.containsMatchIn(line) && !bullet.containsMatchIn(line)
                val items = ArrayList<List<MdBlock>>()
                while (i < lines.size) {
                    val cur = lines[i]
                    val m = (if (ordered) numbered.find(cur) else bullet.find(cur)) ?: break
                    val own = arrayListOf(m.groupValues[3])
                    i += 1
                    // Lines indented under the item (a nested list, a continuation) belong to it.
                    while (i < lines.size) {
                        val next = lines[i]
                        if (indented.containsMatchIn(next)) {
                            own += next.replace(indentCut, "")
                        } else if (next.isBlank() && indented.containsMatchIn(lines.getOrElse(i + 1) { "" })) {
                            own += ""
                        } else {
                            break
                        }
                        i += 1
                    }
                    items += if (depth < MAX_DEPTH) parseBlocks(own.joinToString("\n"), depth + 1) else emptyList()
                }
                blocks += MdBlock.ListBlock(ordered, items)
                continue
            }
            para += line
            i += 1
        }
        endPara()
        return blocks
    }

    private fun inlineText(nodes: List<MdInline>): String = nodes.joinToString("") {
        when (it) {
            MdInline.Br -> " "
            is MdInline.Text -> it.text
            is MdInline.Code -> it.text
            is MdInline.Strong -> inlineText(it.children)
            is MdInline.Em -> inlineText(it.children)
            is MdInline.Del -> inlineText(it.children)
            is MdInline.Link -> inlineText(it.children)
        }
    }

    private fun blockText(b: MdBlock): String = when (b) {
        is MdBlock.Paragraph -> inlineText(b.children)
        is MdBlock.Heading -> inlineText(b.children)
        is MdBlock.CodeBlock -> b.text
        is MdBlock.Quote -> b.children.joinToString(" ") { blockText(it) }
        is MdBlock.ListBlock -> b.items.joinToString(" ") { item -> item.joinToString(" ") { blockText(it) } }
        MdBlock.Rule -> ""
    }

    /** The text on one line without its marks: a link is its words, a list its items, a rule nothing. */
    fun plainText(markdown: String): String =
        parseBlocks(markdown).joinToString(" ") { blockText(it) }.replace(Regex("\\s+"), " ").trim()

    /** [parseBlocks] that never throws: a stack that gives out on a hostile text leaves the text as one paragraph. */
    fun safeBlocks(text: String): List<MdBlock> = try {
        parseBlocks(text)
    } catch (_: StackOverflowError) {
        listOf(MdBlock.Paragraph(listOf(MdInline.Text(text.take(MAX_INPUT)))))
    } catch (_: RuntimeException) {
        listOf(MdBlock.Paragraph(listOf(MdInline.Text(text.take(MAX_INPUT)))))
    }
}
