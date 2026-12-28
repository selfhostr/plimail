package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.ui.dateFormat
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import kotlinx.coroutines.launch
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.clickable
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.ui.clockText
import io.selfhostr.plimail.core.ui.uses24Hour
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The words of what « Publier » says is missing. */
internal val PublishProblem.message: Int
    get() = when (this) {
        PublishProblem.TitleRequired -> R.string.chat_post_title_required
        PublishProblem.BodyRequired -> R.string.chat_post_body_required
        PublishProblem.TitleTooLong -> R.string.chat_post_title_long
        PublishProblem.BodyTooLong -> R.string.chat_post_body_long
    }

/** The webhook's state in words (never the colour alone). */
@Composable
private fun statusWord(status: String): String? = when (status) {
    "ok" -> stringResource(R.string.chat_status_ok)
    "warn" -> stringResource(R.string.chat_status_warn)
    "bad" -> stringResource(R.string.chat_status_bad)
    else -> null
}

private fun statusColor(status: String, colors: io.selfhostr.plimail.core.designsystem.PlimailColors): Color? = when (status) {
    "ok" -> colors.signal
    "warn" -> colors.advisory
    "bad" -> colors.warning
    else -> null
}

/** The mark before a name: a coloured dot or an emoji. A dot from a webhook says its meaning in words; one from a circle emoji is already said by the text. */
@Composable
internal fun PostMarkView(mark: PostMark) {
    val colors = PlimailTheme.colors
    when (mark) {
        is PostMark.Emoji -> Text(mark.emoji, style = TextStyle(fontSize = 16.sp), modifier = Modifier.clearAndSetSemantics { })
        is PostMark.Dot -> {
            val color = statusColor(mark.status, colors) ?: return
            val word = if (mark.fromEmoji) null else statusWord(mark.status)
            Box(
                Modifier.size(10.dp).background(color, CircleShape).then(
                    if (word != null) Modifier.semantics { contentDescription = word; role = Role.Image } else Modifier.clearAndSetSemantics { },
                ),
            )
        }
    }
}

/** What names the open post in the bar: its heading without the mark, else its title. */
@Composable
internal fun postBarTitle(state: ChatThreadUiState): String {
    val raw = state.postHeading?.takeIf { it.isNotBlank() } ?: state.post?.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.chat_post_untitled)
    return postMark(raw, state.post?.card?.status).title
}

private val dayDate get() = dateFormat("d MMM")

/**
 * The posts of a posts channel, like messages: the newest at the BOTTOM, next to the field, grouped by day of their last
 * activity with the day above its posts. The list is drawn bottom-up (index 0 is the newest), so a new page of older
 * posts, appended at the far end, shows at the top without moving what is in view. The channel opens on its newest post
 * ([ChatThreadUiState.visit]); coming back from a post lands where the reader was, and a round arrow goes to the newest.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun PostsList(state: ChatThreadUiState, actions: ChatThreadActions, onMenu: (String) -> Unit) {
    val zone = remember { ZoneId.systemDefault() }
    val today = remember { LocalDate.now() }
    val groups = remember(state.postList) { groupPostsByDay(state.postList, zone) }
    val listState = rememberLazyListState()
    val total = state.postList.size + groups.size
    // The top is in view: older posts.
    LaunchedEffect(listState, total) {
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 }.collect { last ->
            if (total > 0 && last >= total - 3) actions.loadOlder()
        }
    }
    val h24 = uses24Hour()
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val away by remember { androidx.compose.runtime.derivedStateOf { listState.firstVisibleItemIndex > 2 } }
    // A new post at the bottom: followed when the reader was there; higher up nothing moves and the arrow says so.
    val newest = state.postList.firstOrNull()?.id
    var seenNewest by remember { androidx.compose.runtime.mutableStateOf(newest) }
    // Read while the new rows are not laid out yet: after, the index has moved by their number (several come at once when
    // the app is back in front) and says nothing of the reader.
    val before = remember(newest) { androidx.compose.runtime.snapshots.Snapshot.withoutReadObservation { listState.firstVisibleItemIndex } }
    LaunchedEffect(newest) {
        if (ChatScrollRules.followsNewest(seenNewest, newest, before)) listState.scrollToItem(0)
        seenNewest = newest
    }
    // Saved with the position: a list brought back for another visit than the one it was left in shows its newest post.
    var visit by androidx.compose.runtime.saveable.rememberSaveable { androidx.compose.runtime.mutableLongStateOf(state.visit) }
    LaunchedEffect(state.visit) {
        if (visit == state.visit) return@LaunchedEffect
        listState.scrollToItem(0)
        visit = state.visit
    }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize().testTag("chatPosts"), state = listState, reverseLayout = true, contentPadding = PaddingValues(vertical = 8.dp)) {
            groups.forEach { (date, rows) ->
                // Bottom-up: the posts of the day, the newest first, then the day's header above them.
                items(rows, key = { it.id }) { row ->
                    PostRow(row, state, h24, zone, onOpen = { actions.openPost(row.id) }, onMenu = { onMenu(row.id) })
                }
                item(key = "day-$date") { DayHeader(date, today) }
            }
            if (state.loadingMorePosts) {
                item(key = "older") {
                    val label = stringResource(R.string.chat_loading_older)
                    Box(Modifier.fillMaxWidth().padding(12.dp).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = PlimailTheme.colors.ink2)
                    }
                }
            }
        }
        if (away) {
            val label = stringResource(R.string.chat_post_newest)
            Box(
                Modifier.align(Alignment.BottomEnd).padding(16.dp).size(44.dp).background(PlimailTheme.colors.canvas, CircleShape)
                    .border(1.dp, PlimailTheme.colors.line, CircleShape).clip(CircleShape)
                    .clickable(role = Role.Button, onClickLabel = label) { scope.launch { listState.animateScrollToItem(0) } }
                    .semantics { contentDescription = label }.testTag("postsNewest"),
                contentAlignment = Alignment.Center,
            ) { Icon(Symbols.ArrowBack, contentDescription = null, tint = PlimailTheme.colors.ink, modifier = Modifier.size(22.dp).rotate(-90f)) }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun PostRow(row: ChatPostSummary, state: ChatThreadUiState, h24: Boolean, zone: ZoneId, onOpen: () -> Unit, onMenu: () -> Unit) {
    val colors = PlimailTheme.colors
    val named = if (row.deleted) null else postMark(row.name() ?: stringResource(R.string.chat_post_untitled), row.status)
    val time = parseInstant(row.lastActivityAt)?.atZone(zone)?.toLocalTime()?.let { clockText(it, h24) }.orEmpty()
    val deletedText = stringResource(R.string.chat_message_deleted)
    val replies = if (row.replyCount > 0) pluralStringResource(R.plurals.chat_post_replies, row.replyCount, row.replyCount) else null
    val status = row.status?.let { statusWord(it) }
    // What a screen reader hears: the name, who, how it stands, the replies and the hour (never the colour alone).
    val label = listOfNotNull(if (row.deleted) deletedText else named?.title, row.authorName.takeIf { it.isNotBlank() }, status, replies, time.takeIf { it.isNotEmpty() })
        .joinToString(", ")
    val menu = stringResource(R.string.chat_post_menu)
    // Editing and deleting have their own rules: the menu opens for either.
    val tool = state.canEditRow(row) || state.deletePromptFor(row) != null
    Row(
        Modifier.fillMaxWidth().heightIn(min = 64.dp)
            .combinedClickable(role = Role.Button, onClick = onOpen, onLongClick = if (tool) onMenu else null)
            .semantics(mergeDescendants = true) {
                contentDescription = label
                if (tool) customActions = listOf(CustomAccessibilityAction(menu) { onMenu(); true })
            }
            .padding(horizontal = 16.dp, vertical = 10.dp)
            .testTag("post-${row.id}"),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // No picture and no initials of people in a posts channel: the name and the date only.
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                // A mark only when there is one: no empty room is kept for it.
                named?.mark?.let { PostMarkView(it) }
                Text(
                    if (row.deleted) deletedText else named?.title.orEmpty(),
                    style = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, fontStyle = if (row.deleted) FontStyle.Italic else FontStyle.Normal),
                    color = colors.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }
            val preview = row.previewLine()
            if (preview.isNotEmpty()) {
                Text(preview, style = TextStyle(fontSize = 14.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
        Column(horizontalAlignment = Alignment.End) {
            if (row.replyCount > 0) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    Icon(Symbols.Reply, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(14.dp))
                    Text(row.replyCount.toString(), style = TextStyle(fontSize = 12.sp), color = colors.ink2)
                }
            }
            Text(time, style = TextStyle(fontSize = 12.sp), color = colors.ink3)
        }
    }
}

/**
 * The open post at the top of its thread: who wrote it and when, its name with the mark, the webhook's state in words,
 * its text from `bodyStart` (the heading line is not repeated), the webhook's card without its title, its files and
 * reactions as a message has them, and how many replies follow.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun PostHeader(state: ChatThreadUiState, actions: ChatThreadActions, onReact: (String) -> Unit, onView: (String) -> Unit, onNames: (ChatReaction) -> Unit) {
    val post = state.post ?: return
    val colors = PlimailTheme.colors
    val zone = remember { ZoneId.systemDefault() }
    val h24 = uses24Hour()
    val moment = parseInstant(post.createdAt)?.atZone(zone)
    val when_ = moment?.let { "${dayDate.format(it)} ${clockText(it.toLocalTime(), h24)}" }.orEmpty()
    val title = state.postHeading?.takeIf { it.isNotBlank() } ?: post.title?.takeIf { it.isNotBlank() } ?: stringResource(R.string.chat_post_untitled)
    val status = post.card?.status
    val named = postMark(title, status)
    val react = stringResource(R.string.chat_react)
    val body = postBody(post.shownText(), state.postBodyStart)
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp).testTag("postHeader")
            .then(
                if (post.deleted) Modifier else Modifier.combinedClickable(onClick = {}, onLongClick = { onReact(post.id) })
                    .semantics { customActions = listOf(CustomAccessibilityAction(react) { onReact(post.id); true }) },
            ),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column {
                Text(post.authorName, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    if (post.editedAt != null && !post.deleted) "$when_ · ${editedLabel(post)}" else when_,
                    style = TextStyle(fontSize = 12.sp),
                    color = colors.ink2,
                )
            }
        }
        if (!post.deleted) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                named.mark?.let { PostMarkView(it) }
                Text(
                    named.title,
                    style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.Bold, lineHeight = 26.sp),
                    color = colors.ink,
                    modifier = Modifier.weight(1f, fill = false).semantics { heading() },
                )
                status?.let { s -> statusWord(s)?.let { Text(it, style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium), color = colors.ink2) } }
            }
        }
        if (post.deleted) {
            Text(
                stringResource(R.string.chat_message_deleted),
                style = TextStyle(fontSize = 15.sp, fontStyle = FontStyle.Italic),
                color = colors.ink2,
                modifier = Modifier.testTag("deleted-${post.id}"),
            )
        } else {
            post.attachments.forEach { attachment ->
                if (attachment.inlinePicture && attachment.voice == null) {
                    InlinePicture(attachment, onView, onOpenElsewhere = actions::open)
                } else {
                    FileCard(attachment, colors.ink, opening = state.opening == attachment.id) { actions.open(attachment) }
                }
            }
            post.gifs.forEach { gif -> GifPicture(gif, onView) }
            if (body.isNotBlank()) MarkdownView(body, colors.ink)
            post.card?.let { CardBody(it, colors.ink, showTitle = false) }
            LinkPreviewCards(post, state.myId, actions, onLongPress = { onReact(post.id) })
            if (post.reactions.isNotEmpty()) {
                ReactionChips(post, mine = false, onNames = onNames) { emoji -> actions.toggleReaction(post.id, emoji) }
            }
        }
        val replies = state.replies.size
        Text(
            if (replies == 0) stringResource(R.string.chat_post_no_replies) else pluralStringResource(R.plurals.chat_post_replies, replies, replies),
            style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium),
            color = colors.ink2,
            modifier = Modifier.padding(top = 6.dp).semantics { heading() },
        )
        RowDivider()
    }
}
