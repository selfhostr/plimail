package io.selfhostr.plimail.feature.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.ThemedMenu

/**
 * The cards of a message's links. In a bubble ([ink], the colour of its text) they are its lower part: its ground, its
 * width, its corners. Under a post, which has no bubble, each is a card of its own. A long press offers the author to take one off; for anybody else it is
 * the message's own ([onLongPress]), never the link opening.
 */
@Composable
internal fun LinkPreviewCards(message: ChatMessage, myId: String?, actions: ChatThreadActions, onLongPress: () -> Unit = {}, ink: Color? = null) {
    if (message.previews.isEmpty()) return
    val mine = ChatLinkPreviewRules.canRemove(message, myId)
    Column(if (ink == null) Modifier.padding(top = 4.dp) else Modifier, verticalArrangement = Arrangement.spacedBy(if (ink == null) 6.dp else 0.dp)) {
        message.previews.forEachIndexed { index, preview ->
            if (ink != null && index > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(ink.copy(alpha = 0.15f)))
            LinkPreviewCard(preview, onRemove = if (mine) ({ actions.removePreview(message.id, preview.id) }) else null, onLongPress = onLongPress, ink = ink)
        }
    }
}

/**
 * One card. What the page says is plain text; the picture comes from this instance with the session, through the
 * chat's own loader and cache. The decisions (which layout, who may remove) are in ChatLinkPreviews.kt.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun LinkPreviewCard(preview: ChatLinkPreview, onRemove: (() -> Unit)?, onLongPress: () -> Unit = {}, ink: Color? = null) {
    val colors = PlimailTheme.colors
    val uri = LocalUriHandler.current
    var failed by remember(preview.id) { mutableStateOf(false) }
    var menu by remember(preview.id) { mutableStateOf(false) }
    val layout = ChatLinkPreviewLayout.of(preview, imageFailed = failed)
    val remove = stringResource(R.string.chat_preview_remove)
    val shape = if (ink == null) RoundedCornerShape(14.dp) else RectangleShape
    val room = if (ink == null) PaddingValues(10.dp) else PaddingValues(horizontal = 14.dp, vertical = 10.dp)
    Box {
        Surface(
            shape = shape,
            color = if (ink == null) colors.surface2 else Color.Transparent,
            border = if (ink == null) BorderStroke(1.dp, colors.line) else null,
            modifier = Modifier.testTag("linkPreview-${preview.id}").then(if (ink == null) Modifier.widthIn(max = 300.dp) else Modifier.fillMaxWidth()).clip(shape)
                .combinedClickable(
                    role = Role.Button,
                    onClick = { if (ChatLinkPreviewRules.opens(preview.url)) runCatching { uri.openUri(preview.url) } },
                    onLongClick = if (onRemove != null) ({ menu = true }) else onLongPress,
                )
                // One element for a screen reader: the site and the title.
                .clearAndSetSemantics {
                    contentDescription = preview.spoken
                    role = Role.Button
                    if (onRemove != null) customActions = listOf(CustomAccessibilityAction(remove) { onRemove(); true })
                },
        ) {
            when (layout) {
                ChatLinkPreviewLayout.TextOnly -> PreviewText(preview, Modifier.padding(room), ink)
                is ChatLinkPreviewLayout.Large -> Column {
                    // The room is the picture's own ratio: the list does not move when it loads.
                    Box(Modifier.fillMaxWidth().aspectRatio(layout.aspect).background(colors.surfaceRaised)) {
                        PreviewPicture(preview.image?.src, Modifier.matchParentSize(), 720) { failed = true }
                        if (layout.video) {
                            Box(Modifier.align(Alignment.Center).size(48.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)), contentAlignment = Alignment.Center) {
                                Icon(VoiceIcons.Play, contentDescription = null, tint = Color.White, modifier = Modifier.size(26.dp))
                            }
                        }
                    }
                    PreviewText(preview, Modifier.padding(room), ink)
                }
                ChatLinkPreviewLayout.Thumbnail -> Row(Modifier.padding(room), horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.Top) {
                    PreviewText(preview, Modifier.weight(1f), ink)
                    PreviewPicture(
                        preview.image?.src,
                        Modifier.size(ChatLinkPreviewLayout.THUMBNAIL_DP.dp).clip(RoundedCornerShape(10.dp)).background(colors.surfaceRaised),
                        ChatLinkPreviewLayout.THUMBNAIL_DP * 3,
                    ) { failed = true }
                }
            }
        }
        if (onRemove != null) {
            ThemedMenu(
                expanded = menu,
                onDismiss = { menu = false },
                sections = listOf(listOf(MenuAction(remove, Symbols.Delete, onClick = onRemove))),
            )
        }
    }
}

@Composable
private fun PreviewText(preview: ChatLinkPreview, modifier: Modifier, ink: Color?) {
    val colors = PlimailTheme.colors
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        if (preview.siteName.isNotEmpty()) {
            Text(preview.siteName, style = TextStyle(fontSize = 12.sp), color = ink?.copy(alpha = 0.7f) ?: colors.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Text(preview.title, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold), color = ink ?: colors.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
        preview.description?.let {
            Text(it, style = TextStyle(fontSize = 13.sp), color = ink?.copy(alpha = 0.8f) ?: colors.ink2, maxLines = 3, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** The card's picture through [LocalChatMedia] (this instance only: [src] is always a path); [onFailed] when it cannot be read. */
@Composable
private fun PreviewPicture(src: String?, modifier: Modifier, maxPx: Int, onFailed: () -> Unit) {
    val media = LocalChatMedia.current
    var picture by remember(src) { mutableStateOf<ChatPicture?>(null) }
    LaunchedEffect(src) {
        val path = src?.takeIf { ChatLinkPreviewRules.isOwnPath(it) } ?: return@LaunchedEffect
        picture = media.picture(path, maxPx, animate = false)
        if (picture == null) onFailed()
    }
    val still = picture as? ChatPicture.Still
    if (still != null) Image(still.bitmap, contentDescription = null, modifier = modifier, contentScale = ContentScale.Crop) else Box(modifier)
}
