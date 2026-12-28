package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme

/** The robot of the bot channel and of the messages of bots (Material `smart_toy`, Apache 2.0, 24 dp viewport). */
internal object BotIcons {
    val Bot: ImageVector by lazy {
        ImageVector.Builder("Bot", 24.dp, 24.dp, 24f, 24f).apply {
            addPath(
                PathParser().parsePathString(
                    "M20 9V7c0-1.1-.9-2-2-2h-3c0-1.66-1.34-3-3-3S9 3.34 9 5H6c-1.1 0-2 .9-2 2v2c-1.66 0-3 1.34-3 3s1.34 3 3 3v4c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2v-4c1.66 0 3-1.34 3-3s-1.34-3-3-3z" +
                        "M7.5 11.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5S9.83 13 9 13s-1.5-.67-1.5-1.5z" +
                        "M16 17H8v-2h8v2z" +
                        "M15 13c-.83 0-1.5-.67-1.5-1.5S14.17 10 15 10s1.5.67 1.5 1.5S15.83 13 15 13z",
                ).toNodes(),
                fill = SolidColor(Color.Black),
            )
        }.build()
    }
}

/** The small "Bot" tag next to the name of a bot. */
@Composable
internal fun BotBadge(modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    Text(
        stringResource(R.string.chat_bot),
        style = TextStyle(fontSize = 10.sp, fontWeight = FontWeight.SemiBold),
        color = colors.ink2,
        modifier = modifier.clip(RoundedCornerShape(5.dp)).background(colors.selectedLine).padding(horizontal = 5.dp, vertical = 1.dp),
    )
}

/** The completion over the composer of the bot channel: one line per command, a tap puts it in the field. */
@Composable
internal fun BotSuggestions(suggestions: List<ChatBotSuggestion>, actions: ChatThreadActions) {
    if (suggestions.isEmpty()) return
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.chat_bots_commands)
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp).clip(RoundedCornerShape(14.dp)).background(colors.surface2)
            .semantics { contentDescription = label }.testTag("botSuggestions"),
    ) {
        suggestions.forEach { s ->
            Row(
                Modifier.fillMaxWidth().clickable(role = Role.Button) { actions.chooseSuggestion(s) }.padding(horizontal = 14.dp, vertical = 9.dp)
                    .testTag("botSuggestion-${s.bot.id}-${s.command.name}"),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(s.title, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium), color = colors.ink)
                if (s.command.description.isNotEmpty()) {
                    Text(s.command.description, style = TextStyle(fontSize = 13.sp), color = colors.ink2, maxLines = 1, modifier = Modifier.weight(1f, fill = false))
                }
            }
        }
    }
}

/**
 * [text] with its https links tappable (they open in the browser); any other address is plain text. A text with no
 * https link comes back as it is.
 */
@Composable
internal fun linkified(text: String): AnnotatedString {
    val links = ChatBotRules.links(text)
    if (links.isEmpty()) return AnnotatedString(text)
    val style = TextLinkStyles(SpanStyle(color = PlimailTheme.colors.info, textDecoration = TextDecoration.Underline))
    return buildAnnotatedString {
        var at = 0
        links.forEach { range ->
            append(text.substring(at, range.first))
            withLink(LinkAnnotation.Url(text.substring(range.first, range.last + 1), style)) { append(text.substring(range.first, range.last + 1)) }
            at = range.last + 1
        }
        append(text.substring(at))
    }
}
