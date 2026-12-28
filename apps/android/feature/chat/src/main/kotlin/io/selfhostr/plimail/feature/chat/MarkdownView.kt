package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme

/**
 * A post or a reply drawn from its Markdown ([ChatMarkdown], the web's subset): paragraphs with bold, italic, strike,
 * code and links (http, https, mailto), headings, lists, quotes, code blocks and rules. Not used in an ordinary thread.
 * [ink] is the text's colour; [linkInk] the links' (on a coloured bubble they take the text's own colour, underlined).
 */
@Composable
internal fun MarkdownView(text: String, ink: Color, linkInk: Color = PlimailTheme.colors.info, fontSize: Float = 16f) {
    val blocks = remember(text) { ChatMarkdown.safeBlocks(text) }
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEach { MarkdownBlock(it, ink, linkInk, fontSize, 0) }
    }
}

@Composable
private fun MarkdownBlock(block: MdBlock, ink: Color, linkInk: Color, size: Float, level: Int) {
    val colors = PlimailTheme.colors
    when (block) {
        is MdBlock.Paragraph -> Text(inlineString(block.children, linkInk, colors.surface2), style = TextStyle(fontSize = size.sp, lineHeight = (size * 1.4f).sp), color = ink)
        is MdBlock.Heading -> {
            val scale = when (block.level) { 1 -> 1.5f; 2 -> 1.3f; 3 -> 1.15f; else -> 1f }
            Text(
                inlineString(block.children, linkInk, colors.surface2),
                style = TextStyle(fontSize = (size * scale).sp, lineHeight = (size * scale * 1.3f).sp, fontWeight = FontWeight.Bold),
                color = ink,
            )
        }
        is MdBlock.CodeBlock -> Box(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(colors.surface2).horizontalScroll(rememberScrollState()).padding(10.dp),
        ) {
            Text(block.text, style = TextStyle(fontSize = (size - 2).sp, fontFamily = FontFamily.Monospace), color = ink, softWrap = false)
        }
        is MdBlock.Quote -> Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            Box(Modifier.width(3.dp).fillMaxHeight().background(colors.lineStrong))
            Column(Modifier.padding(start = 10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                block.children.forEach { MarkdownBlock(it, ink.copy(alpha = 0.8f), linkInk, size, level + 1) }
            }
        }
        is MdBlock.ListBlock -> Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            block.items.forEachIndexed { index, item ->
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(if (block.ordered) "${index + 1}." else "•", style = TextStyle(fontSize = size.sp, lineHeight = (size * 1.4f).sp), color = ink, modifier = Modifier.width(if (block.ordered) 26.dp else 14.dp))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        item.forEach { MarkdownBlock(it, ink, linkInk, size, level + 1) }
                    }
                }
            }
        }
        MdBlock.Rule -> Box(Modifier.fillMaxWidth().height(1.dp).background(colors.lineStrong))
    }
}

/** Inline nodes as styled text; a link is a clickable annotation that opens in the browser or the mail app. */
private fun inlineString(nodes: List<MdInline>, linkInk: Color, codeBackground: Color): AnnotatedString = buildAnnotatedString {
    val linkStyle = TextLinkStyles(SpanStyle(color = linkInk, textDecoration = TextDecoration.Underline))
    fun add(nodes: List<MdInline>) {
        for (n in nodes) {
            when (n) {
                is MdInline.Text -> append(n.text)
                MdInline.Br -> append("\n")
                is MdInline.Code -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBackground)) { append(n.text) }
                is MdInline.Strong -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { add(n.children) }
                is MdInline.Em -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { add(n.children) }
                is MdInline.Del -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { add(n.children) }
                is MdInline.Link -> withLink(LinkAnnotation.Url(n.href, linkStyle)) { add(n.children) }
            }
        }
    }
    add(nodes)
}
