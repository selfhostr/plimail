package io.selfhostr.plimail.feature.compose

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.input.VisualTransformation

/**
 * The rich body ("Mise en forme"): light marks typed in the text, shown styled while writing and sent as
 * HTML. `**gras**`, `_italique_`, and lines starting with `- ` for a list. The text stays the source, so the
 * cursor, the keyboard and autosave work on plain characters.
 */
object RichText {
    private val BOLD = Regex("""\*\*(?=\S)(.+?)(?<=\S)\*\*""")
    private val ITALIC = Regex("""(?<![\p{L}\p{N}_])_(?=\S)(.+?)(?<=\S)_(?![\p{L}\p{N}_])""")
    private const val BULLET = "- "

    /** The HTML of the body: one `<div>` a line, `<ul>` for a run of list lines, marks to `<strong>` and `<em>`. */
    fun toHtml(text: String): String {
        val out = StringBuilder()
        var inList = false
        for (line in text.replace("\r\n", "\n").split('\n')) {
            val isItem = line.startsWith(BULLET)
            if (isItem && !inList) out.append("<ul>")
            if (!isItem && inList) out.append("</ul>")
            inList = isItem
            if (isItem) {
                out.append("<li>").append(inline(line.removePrefix(BULLET))).append("</li>")
            } else {
                out.append("<div>").append(if (line.isEmpty()) "<br>" else inline(line)).append("</div>")
            }
        }
        if (inList) out.append("</ul>")
        return out.toString()
    }

    private fun inline(line: String): String {
        val escaped = escapeHtml(line)
        val bold = BOLD.replace(escaped) { "<strong>${it.groupValues[1]}</strong>" }
        return ITALIC.replace(bold) { "<em>${it.groupValues[1]}</em>" }
    }

    /** Wraps the selection in [mark] (or inserts an empty pair at the cursor), keeping what was selected selected. */
    fun wrap(value: TextFieldValue, mark: String): TextFieldValue {
        val start = value.selection.min
        val end = value.selection.max
        val text = value.text
        val inner = text.substring(start, end)
        // Already wrapped: unwrap.
        if (start >= mark.length && text.startsWith(mark, start - mark.length) && text.startsWith(mark, end)) {
            val unwrapped = text.substring(0, start - mark.length) + inner + text.substring(end + mark.length)
            return value.copy(text = unwrapped, selection = TextRange(start - mark.length, end - mark.length))
        }
        val wrapped = text.substring(0, start) + mark + inner + mark + text.substring(end)
        return value.copy(text = wrapped, selection = TextRange(start + mark.length, end + mark.length))
    }

    /** Adds or removes `- ` in front of each line the selection touches. */
    fun toggleList(value: TextFieldValue): TextFieldValue {
        val text = value.text
        val lineStart = if (value.selection.min == 0) 0 else text.lastIndexOf('\n', value.selection.min - 1) + 1
        val lineEnd = text.indexOf('\n', value.selection.max).let { if (it < 0) text.length else it }
        val lines = text.substring(lineStart, lineEnd).split('\n')
        val remove = lines.all { it.startsWith(BULLET) }
        val changed = lines.joinToString("\n") { if (remove) it.removePrefix(BULLET) else BULLET + it }
        val delta = changed.length - (lineEnd - lineStart)
        val first = if (remove) -BULLET.length else BULLET.length
        val selStart = (value.selection.min + first).coerceIn(lineStart, lineStart + changed.length)
        val selEnd = (value.selection.max + delta).coerceIn(selStart, lineStart + changed.length)
        return value.copy(text = text.substring(0, lineStart) + changed + text.substring(lineEnd), selection = TextRange(selStart, selEnd))
    }

    /** Inserts [s] at the cursor, replacing the selection. */
    fun insert(value: TextFieldValue, s: String): TextFieldValue {
        val start = value.selection.min
        val text = value.text.substring(0, start) + s + value.text.substring(value.selection.max)
        return value.copy(text = text, selection = TextRange(start + s.length))
    }

    /** Styles the marks while writing; the characters stay where they are (identity offsets). */
    fun transformation(markColor: Color): VisualTransformation = VisualTransformation { text ->
        TransformedText(styled(text.text, markColor), OffsetMapping.Identity)
    }

    internal fun styled(text: String, markColor: Color): AnnotatedString = buildAnnotatedString {
        append(text)
        val mark = SpanStyle(color = markColor)
        for (m in BOLD.findAll(text)) {
            addStyle(SpanStyle(fontWeight = FontWeight.Bold), m.range.first + 2, m.range.last - 1)
            addStyle(mark, m.range.first, m.range.first + 2)
            addStyle(mark, m.range.last - 1, m.range.last + 1)
        }
        for (m in ITALIC.findAll(text)) {
            addStyle(SpanStyle(fontStyle = FontStyle.Italic), m.range.first + 1, m.range.last)
            addStyle(mark, m.range.first, m.range.first + 1)
            addStyle(mark, m.range.last, m.range.last + 1)
        }
        var offset = 0
        for (line in text.split('\n')) {
            if (line.startsWith(BULLET)) addStyle(mark, offset, offset + 1)
            offset += line.length + 1
        }
    }
}
