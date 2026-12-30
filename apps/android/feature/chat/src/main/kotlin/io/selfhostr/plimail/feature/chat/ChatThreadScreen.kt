package io.selfhostr.plimail.feature.chat

import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.style.TextAlign
import io.selfhostr.plimail.core.designsystem.HeaderButton
import io.selfhostr.plimail.core.designsystem.RoundIconButton
import io.selfhostr.plimail.core.ui.byteUnits
import io.selfhostr.plimail.core.ui.oneDecimal
import io.selfhostr.plimail.core.ui.capitalizedFor
import io.selfhostr.plimail.core.ui.dateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.TextButton
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.repeatOnLifecycle
import io.selfhostr.plimail.core.ui.ChatFocus
import io.selfhostr.plimail.core.ui.NoticeKind
import io.selfhostr.plimail.core.ui.Notices
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.ui.clockText
import io.selfhostr.plimail.core.ui.uses24Hour
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.animateScrollBy
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items as gridItems
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import io.selfhostr.plimail.core.designsystem.Chat
import io.selfhostr.plimail.core.designsystem.MenuAction
import io.selfhostr.plimail.core.designsystem.ThemedConfirmation
import io.selfhostr.plimail.core.designsystem.ThemedMenu
import java.time.LocalDate
import java.time.ZoneId

/** What a conversation asks of its owner. */
internal interface ChatThreadActions : VoiceActions, RecorderActions {
    fun back() {}
    fun setNotifications(notifications: String) {}
    fun onDraft(value: String) {}
    fun send() {}
    fun loadOlder() {}
    fun retry() {}
    fun dismissNotice() {}
    fun newSeen() {}
    fun addFiles(uris: List<String>) {}
    fun removeAttachment(key: Long) {}
    fun open(attachment: ChatAttachment) {}
    fun toggleReaction(messageId: String, emoji: String) {}
    fun openGifs() {}
    fun closeGifs() {}
    fun searchGifs(query: String) {}
    fun moreGifs() {}
    fun sendGif(gif: ChatGif) {}
    fun startEdit(messageId: String) {}
    fun cancelEdit() {}
    fun deleteMessage(messageId: String) {}
    fun removePreview(messageId: String, previewId: String) {}
    fun openGroup() {}
    fun deleteDiscussion() {}
    fun chooseSuggestion(suggestion: ChatBotSuggestion) {}
    fun sendHere() {}
    fun dismissMisplaced() {}
    fun goToBotChannel() {}
    fun onPostTitle(value: String) {}
    fun openPost(postId: String) {}
    fun editPost(postId: String) {}
    fun startPostEdit() {}
    fun cancelPostEdit() {}
    fun askCancelPostEdit() {}
    fun keepPostEdit() {}
    fun savePostEdit() {}
    fun onPostEditTitle(value: String) {}
    fun onPostEditText(value: String) {}
    fun useNewerPost() {}
    fun overwriteNewerPost() {}
    fun deletePost(postId: String) {}
    fun startReply(messageId: String) {}
    fun cancelReply() {}
    fun openOriginal(seq: String) {}
    fun focusHandled() {}
    fun loadNewer() {}
    fun backToLatest() {}
}

@Composable
internal fun ChatThreadRoute(
    onBack: () -> Unit,
    onGroupInfo: (name: String) -> Unit,
    onOpenBotChannel: (BotChannelTarget) -> Unit = {},
    onOpenPost: (postId: String) -> Unit = {},
    onEditPost: (postId: String) -> Unit = {},
    onSwitchToPosts: () -> Unit = {},
    onGone: () -> Unit = {},
    viewModel: ChatThreadViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    PollWhileStarted(ChatThreadViewModel.POLL_MS, viewModel.connected, viewModel::sync)
    // The socket (who is typing, messages and edits at once) only while this screen is on the front: the last screen that
    // leaves it closes the connection, and nothing is sent from the background.
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(viewModel, lifecycle) {
        lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) { viewModel.follow() }
    }
    val context = LocalContext.current
    // In front, with the app in front: a push for this conversation is not shown, the thread reads it at once instead.
    LifecycleResumeEffect(viewModel) {
        ChatFocus.opened(viewModel.conversationId)
        // On screen is read: what was notified before goes.
        Notices.cancel(context, NoticeKind.Chat, ChatFocus.notificationTag(viewModel.conversationId), ChatFocus.NOTIFICATION_ID)
        onPauseOrDispose { ChatFocus.closed(viewModel.conversationId) }
    }
    // Deleted or left: nothing to show any more.
    LaunchedEffect(state.closed) { if (state.closed) onGone() }
    // A conversation opened from a notification that turns out to be a posts channel: its posts take the place of the thread.
    LaunchedEffect(state.conversation?.posts, state.mode) {
        if (state.mode == ThreadMode.Thread && state.conversation?.posts == true) onSwitchToPosts()
    }
    // The post just published opens; the post the user deleted closes.
    LaunchedEffect(state.publishedPostId) {
        val published = state.publishedPostId ?: return@LaunchedEffect
        viewModel.publishedHandled()
        onOpenPost(published)
    }
    LaunchedEffect(state.postDeleted) {
        if (state.postDeleted) { viewModel.postDeletedHandled(); onBack() }
    }
    // "Aller dans #bots": the channel opens with the text typed here.
    LaunchedEffect(state.openBotChannel) {
        val target = state.openBotChannel ?: return@LaunchedEffect
        viewModel.botChannelOpened()
        onOpenBotChannel(target)
    }
    // A file downloaded for a tap: handed to the app the user picks.
    LaunchedEffect(state.toOpen) {
        val downloaded = state.toOpen ?: return@LaunchedEffect
        viewModel.openHandled(failed = !context.openChatFile(downloaded))
    }
    // Leaving the screen (back, another app) stops the sound; a take under way is kept, the microphone not being the background's.
    LifecycleResumeEffect(viewModel) { onPauseOrDispose { viewModel.leaveScreen() } }
    CompositionLocalProvider(LocalChatMedia provides viewModel.media, LocalVoicePlayback provides viewModel.playback.state) {
        ChatThreadScreen(
            state,
            object : ChatThreadActions {
                override fun back() = onBack()
                override fun setNotifications(notifications: String) = viewModel.setNotifications(notifications)
                override fun onDraft(value: String) = viewModel.onDraft(value)
                override fun send() = viewModel.send()
                override fun loadOlder() = viewModel.loadOlder()
                override fun retry() = viewModel.retry()
                override fun dismissNotice() = viewModel.dismissNotice()
                override fun newSeen() = viewModel.newSeen()
                override fun addFiles(uris: List<String>) = viewModel.addFiles(uris)
                override fun removeAttachment(key: Long) = viewModel.removeAttachment(key)
                override fun open(attachment: ChatAttachment) = viewModel.open(attachment)
                override fun toggleReaction(messageId: String, emoji: String) = viewModel.toggleReaction(messageId, emoji)
                override fun openGifs() = viewModel.openGifs()
                override fun closeGifs() = viewModel.closeGifs()
                override fun searchGifs(query: String) = viewModel.searchGifs(query)
                override fun moreGifs() = viewModel.moreGifs()
                override fun sendGif(gif: ChatGif) = viewModel.sendGif(gif)
                override fun startEdit(messageId: String) = viewModel.startEdit(messageId)
                override fun cancelEdit() = viewModel.cancelEdit()
                override fun deleteMessage(messageId: String) = viewModel.deleteMessage(messageId)
                override fun removePreview(messageId: String, previewId: String) = viewModel.removePreview(messageId, previewId)
                override fun openGroup() = onGroupInfo(state.title)
                override fun deleteDiscussion() = viewModel.deleteDiscussion()
                override fun chooseSuggestion(suggestion: ChatBotSuggestion) = viewModel.chooseSuggestion(suggestion)
                override fun sendHere() = viewModel.sendHere()
                override fun dismissMisplaced() = viewModel.dismissMisplaced()
                override fun goToBotChannel() = viewModel.goToBotChannel()
                override fun onPostTitle(value: String) = viewModel.onPostTitle(value)
                override fun openPost(postId: String) = onOpenPost(postId)
                override fun editPost(postId: String) = onEditPost(postId)
                override fun startPostEdit() = viewModel.startPostEdit()
                override fun cancelPostEdit() = viewModel.cancelPostEdit()
                override fun askCancelPostEdit() = viewModel.askCancelPostEdit()
                override fun keepPostEdit() = viewModel.keepPostEdit()
                override fun savePostEdit() = viewModel.savePostEdit()
                override fun onPostEditTitle(value: String) = viewModel.onPostEditTitle(value)
                override fun onPostEditText(value: String) = viewModel.onPostEditText(value)
                override fun useNewerPost() = viewModel.useNewerPost()
                override fun overwriteNewerPost() = viewModel.overwriteNewerPost()
                override fun deletePost(postId: String) = viewModel.deletePost(postId)
                override fun startReply(messageId: String) = viewModel.startReply(messageId)
                override fun cancelReply() = viewModel.cancelReply()
                override fun openOriginal(seq: String) = viewModel.openOriginal(seq)
                override fun focusHandled() = viewModel.focusHandled()
                override fun loadNewer() = viewModel.loadNewer()
                override fun backToLatest() = viewModel.backToLatest()
                override fun startRecording() = viewModel.startRecording()
                override fun stopRecording() = viewModel.stopRecording()
                override fun cancelRecording() = viewModel.cancelRecording()
                override fun recordingPermissionRefused(blocked: Boolean) = viewModel.recordingPermissionRefused(blocked)
                override fun dismissRecorderProblem() = viewModel.dismissRecorderProblem()
                override fun sendVoice() = viewModel.sendVoice()
                override fun toggleDraftVoice() = viewModel.toggleDraftVoice()
                override fun seekDraftVoice(fraction: Float) = viewModel.seekDraftVoice(fraction)
                override fun toggleVoice(attachment: ChatAttachment) = viewModel.toggleVoice(attachment)
                override fun seekVoice(attachment: ChatAttachment, fraction: Float) = viewModel.seekVoice(attachment, fraction)
                override fun cycleVoiceSpeed() = viewModel.cycleVoiceSpeed()
                override fun summarize(messageId: String, attachmentId: String) = viewModel.summarize(messageId, attachmentId)
            },
        )
    }
}

/** Hands the downloaded file to the app the user picks, read only, through the FileProvider of the mail reader (its `attachments/` cache). */
private fun Context.openChatFile(downloaded: DownloadedFile): Boolean = try {
    val uri = FileProvider.getUriForFile(this, "$packageName.attachments", downloaded.file)
    val mime = downloaded.mime.substringBefore(';').trim().lowercase().ifEmpty { "application/octet-stream" }
    val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    startActivity(Intent.createChooser(view, downloaded.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
    true
} catch (_: ActivityNotFoundException) {
    false
} catch (_: IllegalArgumentException) {
    false
}

/**
 * A conversation (iOS `ChatThreadView`): the newest message at the bottom, one author's consecutive messages as a
 * run of touching bubbles with the name above the first and the time under the last, the composer under it. Pictures
 * and GIFs show in the bubble (a tap opens a picture full screen), other files are cards (a tap opens them), the
 * reactions sit under the bubble (a tap adds or removes the user's own) and a long press offers the emoji. Reading up
 * to the top loads older messages.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatThreadScreen(state: ChatThreadUiState, actions: ChatThreadActions) {
    val colors = PlimailTheme.colors
    var reacting by remember { mutableStateOf<String?>(null) }
    var picking by remember { mutableStateOf<String?>(null) }
    var viewing by remember { mutableStateOf<String?>(null) }
    var deleting by remember { mutableStateOf<String?>(null) }
    var naming by remember { mutableStateOf<ChatReaction?>(null) }
    // The row of the posts list whose menu is open, and the one being deleted.
    var rowMenu by remember { mutableStateOf<String?>(null) }
    var deletingRow by remember { mutableStateOf<String?>(null) }
    var postMenu by remember { mutableStateOf(false) }
    // The card of the other person of a direct message.
    var person by remember { mutableStateOf(false) }
    Surface(Modifier.fillMaxSize(), color = colors.canvas) {
        Column(Modifier.fillMaxSize().statusBarsPadding().imePadding()) {
            ThreadBar(state, actions, postMenu, { postMenu = it }, onPerson = { person = true }, onDeletePost = { state.post?.let { p -> deleting = p.id } })
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    state.error != null && state.blank ->
                        ChatEmpty(stringResource(state.error.message), Symbols.Warning, retry = actions::retry)
                    state.loading && state.blank -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                    }
                    state.empty -> ChatEmpty(stringResource(if (state.postsList) R.string.chat_posts_none else R.string.chat_no_message), null)
                    state.postsList -> PostsList(state, actions, onMenu = { rowMenu = it })
                    else -> MessageList(state, actions, onReact = { reacting = it }, onView = { viewing = it }, onNames = { naming = it })
                }
                // Over the list, never in it: it moves nothing.
                if (state.mode != ThreadMode.PostList && state.typing.isNotEmpty()) {
                    TypingPill(state.typing, Modifier.align(Alignment.BottomStart).padding(start = 12.dp, bottom = 6.dp))
                }
                if (state.detached) BackToLatest(actions::backToLatest, Modifier.align(Alignment.BottomEnd).padding(end = 12.dp, bottom = 10.dp))
            }
            state.notice?.let { ChatNotice(stringResource(it.message)) }
            RecorderNotice(state.recorder, actions)
            if (state.tooLong) ChatNotice(stringResource(R.string.chat_too_long))
            state.postProblem?.let { ChatNotice(stringResource(it.message)) }
            BotSuggestions(state.suggestions, actions)
            Composer(state, actions)
        }
    }
    if (state.misplaced != null) {
        val here = stringResource(R.string.chat_bots_send_here)
        val channel = state.botChannelId?.let { stringResource(R.string.chat_bots_go, state.botChannelName) }
        ThemedConfirmation(
            title = stringResource(R.string.chat_bots_misplaced, state.botChannelName),
            message = stringResource(R.string.chat_bots_misplaced_detail),
            actions = listOfNotNull(
                channel?.let { MenuAction(it, Symbols.Chat, onClick = actions::goToBotChannel) },
                MenuAction(here, Symbols.Send, onClick = actions::sendHere),
            ),
            cancel = stringResource(R.string.chat_cancel),
            onDismiss = actions::dismissMisplaced,
        )
    }
    reacting?.let { id ->
        val message = state.messages.firstOrNull { it.id == id }
        if (message == null) {
            reacting = null
        } else {
            ReactionSheet(
                message = message,
                onPick = { emoji -> reacting = null; actions.toggleReaction(id, emoji) },
                onMore = { reacting = null; picking = id },
                onReply = if (state.canReply(message)) ({ reacting = null; actions.startReply(id) }) else null,
                onEdit = if (state.canEditInComposer(message)) ({ reacting = null; actions.startEdit(id) }) else null,
                onDelete = if (state.deletePrompt(message) != null) ({ reacting = null; deleting = id }) else null,
                onDismiss = { reacting = null },
            )
        }
    }
    picking?.let { id ->
        EmojiSheet(onPick = { emoji -> picking = null; actions.toggleReaction(id, emoji) }, onDismiss = { picking = null })
    }
    deleting?.let { id ->
        val prompt = state.messages.firstOrNull { it.id == id }?.let { state.deletePrompt(it) } ?: ChatDeletePrompt.Message
        AlertDialog(
            onDismissRequest = { deleting = null },
            title = { Text(stringResource(prompt.title)) },
            text = { Text(deleteBody(prompt)) },
            confirmButton = {
                TextButton(onClick = { deleting = null; actions.deleteMessage(id) }, modifier = Modifier.testTag("deleteConfirm")) {
                    Text(stringResource(R.string.chat_delete), color = colors.warningInk)
                }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text(stringResource(R.string.chat_cancel)) } },
        )
    }
    state.postEdit?.let { PostEditDialog(it, actions) }
    rowMenu?.let { rowId ->
        val row = state.postList.firstOrNull { it.id == rowId }
        if (row == null) {
            rowMenu = null
        } else {
            ThemedMenu(
                expanded = true,
                onDismiss = { rowMenu = null },
                sections = listOf(
                    listOfNotNull(
                        if (state.canEditRow(row)) MenuAction(stringResource(R.string.chat_edit), Symbols.Edit) { rowMenu = null; actions.editPost(rowId) } else null,
                        state.deletePromptFor(row)?.let { MenuAction(stringResource(R.string.chat_delete_post), Symbols.Delete) { rowMenu = null; deletingRow = rowId } },
                    ),
                ).filter { it.isNotEmpty() },
            )
        }
    }
    deletingRow?.let { rowId ->
        val row = state.postList.firstOrNull { it.id == rowId }
        val prompt = row?.let { state.deletePromptFor(it) }
        if (prompt == null) {
            deletingRow = null
        } else {
            AlertDialog(
                onDismissRequest = { deletingRow = null },
                title = { Text(stringResource(prompt.title)) },
                text = { Text(deleteBody(prompt)) },
                confirmButton = {
                    TextButton(onClick = { deletingRow = null; actions.deletePost(rowId) }, modifier = Modifier.testTag("deletePostConfirm")) {
                        Text(stringResource(R.string.chat_delete), color = colors.warningInk)
                    }
                },
                dismissButton = { TextButton(onClick = { deletingRow = null }) { Text(stringResource(R.string.chat_cancel)) } },
            )
        }
    }
    naming?.let { reaction -> ReactorsDialog(reaction) { naming = null } }
    state.gif?.let { GifSheet(it, actions) }
    viewing?.let { path -> FullImage(path) { viewing = null } }
    if (person) PersonSheet(state) { person = false }
}

@Composable
private fun ThreadBar(state: ChatThreadUiState, actions: ChatThreadActions, menuOpen: Boolean, setMenu: (Boolean) -> Unit, onPerson: () -> Unit, onDeletePost: () -> Unit) {
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(start = 2.dp, end = Space.s2).heightIn(min = 52.dp), verticalAlignment = Alignment.CenterVertically) {
            HeaderButton(Symbols.ArrowBackIosNew, stringResource(R.string.chat_back), actions::back, Modifier.testTag("chatBackButton"))
            BarTitle(state, Modifier.weight(1f), onPerson = onPerson, onGroup = actions::openGroup)
            val post = state.post
            if (state.postId != null) {
                if (post != null && state.canEdit(post)) {
                    HeaderButton(Symbols.Edit, stringResource(R.string.chat_post_edit), actions::startPostEdit, Modifier.testTag("postEditButton"))
                }
                if (post != null && state.deletePrompt(post) != null) {
                    Box {
                        HeaderButton(Symbols.MoreHoriz, stringResource(R.string.chat_post_menu), { setMenu(true) }, Modifier.testTag("postMenuButton"))
                        ThemedMenu(
                            expanded = menuOpen,
                            onDismiss = { setMenu(false) },
                            sections = listOf(listOf(MenuAction(stringResource(R.string.chat_delete_post), Symbols.Delete) { setMenu(false); onDeletePost() })),
                        )
                    }
                }
            } else {
                state.own?.takeIf { bellShown(it, state.postId) }?.let { ThreadBell(it, state.usual, actions) }
            }
            if (state.postId == null && state.direct && state.features.conversationActions) DirectMenu(state.title, actions::deleteDiscussion)
            if (state.postId == null && !state.direct && state.kindResolved) {
                HeaderButton(Symbols.Group, stringResource(R.string.chat_group_info), actions::openGroup, Modifier.testTag("groupInfoButton"))
            }
        }
        RowDivider()
    }
}

/** The top bar's menu of a direct message: « Supprimer la discussion », asked first. */
@Composable
private fun DirectMenu(name: String, onDelete: () -> Unit) {
    var open by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    Box {
        HeaderButton(Symbols.MoreHoriz, stringResource(R.string.chat_row_menu), { open = true }, Modifier.testTag("directMenuButton"))
        ThemedMenu(
            expanded = open,
            onDismiss = { open = false },
            sections = listOf(listOf(MenuAction(stringResource(R.string.chat_direct_delete), Symbols.Delete, destructive = true) { open = false; asking = true })),
        )
    }
    if (asking) ConversationEndDialog(ConversationEnd.DeleteDirect, name, onDismiss = { asking = false }, onConfirm = onDelete)
}

/** Who or what the conversation is: the person's photo and status, or the channel's coloured disc, beside the name. A tap opens their page. */
@Composable
private fun BarTitle(state: ChatThreadUiState, modifier: Modifier, onPerson: () -> Unit, onGroup: () -> Unit) {
    val colors = PlimailTheme.colors
    val inPost = state.postId != null
    val bots = state.own?.bots == true || (state.botChannelId != null && state.botChannelId == state.conversationId)
    val open = when {
        inPost || !state.kindResolved || bots -> null
        state.direct -> onPerson
        else -> onGroup
    }
    Row(
        modifier.heightIn(min = Size.touch).then(if (open != null) Modifier.clickable(role = Role.Button, onClickLabel = stringResource(R.string.chat_open_profile), onClick = open).testTag("threadTitle") else Modifier),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (!inPost) {
            Box(Modifier.padding(start = 6.dp, end = 10.dp)) {
                when {
                    bots -> ChatAvatar("", size = BAR_AVATAR, glyph = BotIcons.Bot)
                    state.kindResolved && !state.direct -> ChannelDisc(state.conversationId, BAR_AVATAR.dp, muted = state.own?.muted == true)
                    else -> ChatAvatar(
                        initialOf(state.title),
                        size = BAR_AVATAR,
                        photoPath = state.peerId?.let { state.photos[it] },
                        status = state.peerId?.let { state.presence[it] },
                    )
                }
            }
        }
        Column(Modifier.weight(1f).padding(start = 6.dp)) {
            // An open post is named by its heading (the mark and the status are on the post itself).
            Text(
                if (inPost) postBarTitle(state) else state.title,
                style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                color = colors.ink,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.semantics { heading() },
            )
            if (inPost && state.title.isNotBlank()) {
                Text(state.title, style = TextStyle(fontSize = 12.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

/** The photo of the bar (dp). */
private const val BAR_AVATAR = 30

/** The person one writes to: their photo, name, job title and status. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun PersonSheet(state: ChatThreadUiState, onDismiss: () -> Unit) {
    val colors = PlimailTheme.colors
    val person = state.peer
    val status = state.peerId?.let { state.presence[it] }
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.surfaceRaised,
    ) {
        Column(
            Modifier.fillMaxWidth().navigationBarsPadding().padding(start = 24.dp, end = 24.dp, top = 24.dp, bottom = 32.dp).testTag("personSheet"),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Box(Modifier.padding(bottom = 12.dp)) {
                ChatAvatar(initialOf(state.title), size = 80, photoPath = state.peerId?.let { state.photos[it] }, status = status)
            }
            Text(state.title, style = TextStyle(fontSize = 20.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center), color = colors.ink, modifier = Modifier.semantics { heading() })
            person?.jobTitle?.takeIf { it.isNotBlank() }?.let { Text(it, style = TextStyle(fontSize = 15.sp, textAlign = TextAlign.Center), color = colors.ink2) }
            if (status != null) Text(stringResource(status.label), style = TextStyle(fontSize = 14.sp), color = colors.ink2)
        }
    }
}

@Composable
private fun MessageList(state: ChatThreadUiState, actions: ChatThreadActions, onReact: (String) -> Unit, onView: (String) -> Unit, onNames: (ChatReaction) -> Unit) {
    val zone = remember { ZoneId.systemDefault() }
    val legacy = !state.inPostsChannel
    val items = remember(state.messages, state.myId, state.direct, state.postId, legacy, state.newFrom) { buildThread(state.replies, state.myId, zone, showNames = !state.direct, legacyQuotes = legacy, newFrom = state.newFrom) }
    // What each reply answers (an older quote in the text included, outside a posts channel), by message id.
    val answers = remember(state.messages, state.people, legacy) {
        val members = state.people.values
        state.messages.mapNotNull { m -> ChatReplies.repliedTo(m, state.messages, members, legacy)?.let { m.id to it } }.toMap()
    }
    var flash by remember { mutableStateOf<String?>(null) }
    // Newest first, drawn bottom-up: the newest message sits at the bottom edge, and a keyboard or a new message
    // does not move what is being read.
    val reversed = remember(items) { items.asReversed() }
    val listState = rememberLazyListState()
    val today = remember { LocalDate.now() }
    val newest = state.replies.lastOrNull()
    // A post opens at its start, its replies below (not at the end of a long one); until then nothing follows the newest.
    val inPost = state.postId != null && state.post != null
    var positioned by androidx.compose.runtime.saveable.rememberSaveable(state.postId) { mutableStateOf(state.postId == null) }
    LaunchedEffect(inPost, positioned) {
        if (!inPost || positioned) return@LaunchedEffect
        listState.scrollToItem(reversed.size)
        val info = listState.layoutInfo
        info.visibleItemsInfo.firstOrNull { it.key == "post-header" }?.let { header ->
            val viewport = info.viewportEndOffset - info.viewportStartOffset
            listState.scrollBy(ChatScrollRules.postStartDelta(header.size, viewport))
        }
        positioned = true
    }
    // Read while the new rows are not laid out yet (after, the index has moved by their number): was the reader at the end?
    val wasAtEnd = remember(newest?.id) { androidx.compose.runtime.snapshots.Snapshot.withoutReadObservation { ChatScrollRules.wasAtEnd(listState.firstVisibleItemIndex) } }
    // A message arrives (one, or several after a cut): follow it when the bottom was in view, or when it is the user's own.
    LaunchedEffect(newest?.id) {
        if (!positioned) return@LaunchedEffect
        if (newest != null && ChatScrollRules.followsMessage(state.detached, state.focusSeq != null, if (wasAtEnd) 0 else FAR, newest.authorId == state.myId)) {
            listState.animateScrollToItem(0)
        }
    }
    // The reader is at the end: what is new is seen; the line stays a few seconds, then goes.
    val away by remember { androidx.compose.runtime.derivedStateOf { listState.firstVisibleItemIndex > 1 } }
    // Followed, not read once: the new rows put the reader higher up for an instant, and where the phone's animations are off
    // the list is back at its end within the same frame, so the composition never hears of it.
    LaunchedEffect(state.newFrom, state.newCount) {
        if (state.newFrom == null) return@LaunchedEffect
        snapshotFlow { away }.collectLatest { higherUp ->
            if (!higherUp) {
                kotlinx.coroutines.delay(NEW_LINE_MS)
                actions.newSeen()
            }
        }
    }
    // The original of a reply is brought into view and marked for a moment.
    val focus = state.focusSeq
    LaunchedEffect(focus, reversed) {
        if (focus == null) return@LaunchedEffect
        val index = reversed.indexOfFirst { it is ThreadItem.Bubble && it.message.seq == focus }
        if (index < 0) return@LaunchedEffect actions.focusHandled()
        listState.scrollToItem(index)
        val info = listState.layoutInfo
        info.visibleItemsInfo.firstOrNull { it.index == index }?.let { item ->
            val lift = ChatScrollRules.liftOriginal(item.offset, item.size, info.viewportEndOffset - info.viewportStartOffset)
            if (lift > 0f) listState.animateScrollBy(-lift)
        }
        flash = (reversed[index] as ThreadItem.Bubble).message.id
        actions.focusHandled()
    }
    LaunchedEffect(flash) {
        if (flash != null) {
            kotlinx.coroutines.delay(2_500)
            flash = null
        }
    }
    // Reading down a page that is not the newest: the messages after it.
    val jumping = focus != null
    LaunchedEffect(listState, state.detached, jumping) {
        if (state.detached && ChatScrollRules.mayLoadMore(jumping)) snapshotFlow { listState.firstVisibleItemIndex }.collect { if (it <= 1) actions.loadNewer() }
    }
    // The top is in view: older messages.
    LaunchedEffect(listState, reversed.size, jumping) {
        if (!ChatScrollRules.mayLoadMore(jumping)) return@LaunchedEffect
        snapshotFlow { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 }.collect { last ->
            if (reversed.isNotEmpty() && last >= reversed.lastIndex - 2) actions.loadOlder()
        }
    }
    Box(Modifier.fillMaxSize()) {
    LazyColumn(
        Modifier.fillMaxSize().testTag("chatMessages"),
        state = listState,
        reverseLayout = true,
        contentPadding = PaddingValues(start = 12.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
    ) {
        items(reversed, key = { it.key }) { item ->
            when (item) {
                is ThreadItem.Day -> DayHeader(item.date, today)
                ThreadItem.NewLine -> NewMessagesLine()
                is ThreadItem.Bubble -> BubbleRow(item, state, actions, onReact, onView, onNames, answers[item.message.id], flashed = flash == item.message.id, legacyQuotes = legacy)
            }
        }
        // An open post sits above its replies, at the top of the thread.
        if (state.post != null) item(key = "post-header") { PostHeader(state, actions, onReact, onView, onNames) }
        if (state.loadingMore) {
            item(key = "older") {
                val label = stringResource(R.string.chat_loading_older)
                Box(Modifier.fillMaxWidth().padding(12.dp).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = PlimailTheme.colors.ink2)
                }
            }
        }
    }
    // Higher up: nothing moved, and the pill says how many came.
    if (away && state.newCount > 0) {
        val scope = androidx.compose.runtime.rememberCoroutineScope()
        NewMessagesPill(state.newCount, { scope.launch { listState.animateScrollToItem(0) } }, Modifier.align(Alignment.BottomCenter).padding(bottom = 10.dp))
    }
    }
}

private const val FAR = 1_000
private const val NEW_LINE_MS = 4_000L

/** « Nouveaux messages » across the thread, above the first message that came meanwhile. */
@Composable
internal fun NewMessagesLine() {
    val colors = PlimailTheme.colors
    val label = stringResource(R.string.chat_new_messages_line)
    Row(Modifier.fillMaxWidth().padding(vertical = 10.dp).testTag("newMessagesLine").semantics(mergeDescendants = true) { heading() }, verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f).height(1.dp).background(colors.primary))
        Text(label, style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.SemiBold), color = colors.primary, modifier = Modifier.padding(horizontal = 10.dp))
        Box(Modifier.weight(1f).height(1.dp).background(colors.primary))
    }
}

/** « 3 nouveaux messages » over the bottom of the list: a tap goes down to them. */
@Composable
internal fun NewMessagesPill(count: Int, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    Box(
        modifier.clip(androidx.compose.foundation.shape.RoundedCornerShape(20.dp)).background(colors.primary).clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp).testTag("newMessagesPill"),
    ) {
        Text(pluralStringResource(R.plurals.chat_new_messages, count, count), style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold), color = colors.onPrimary)
    }
}

private val dayMonth get() = dateFormat("EEEE d MMMM")
private val dayMonthYear get() = dateFormat("d MMMM yyyy")

@Composable
internal fun DayHeader(date: LocalDate, today: LocalDate) {
    val text = when {
        date == today -> stringResource(R.string.chat_today)
        date == today.minusDays(1) -> stringResource(R.string.chat_yesterday)
        date.year == today.year -> date.format(dayMonth).capitalizedFor()
        else -> date.format(dayMonthYear)
    }
    Box(Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 6.dp), contentAlignment = Alignment.Center) {
        Text(text, style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium), color = PlimailTheme.colors.ink2, modifier = Modifier.semantics { heading() })
    }
}

/** The widest a bubble gets. */
private val BUBBLE_WIDTH = 300.dp

/** Width of a picture or a GIF in a bubble. */
private val MEDIA_WIDTH = 240.dp

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun BubbleRow(
    item: ThreadItem.Bubble,
    state: ChatThreadUiState,
    actions: ChatThreadActions,
    onReact: (String) -> Unit,
    onView: (String) -> Unit,
    onNames: (ChatReaction) -> Unit,
    answer: ChatReplies.Shown? = null,
    flashed: Boolean = false,
    legacyQuotes: Boolean = false,
) {
    val colors = PlimailTheme.colors
    val h24 = uses24Hour()
    val message = item.message
    val big = 18.dp
    val small = 5.dp
    // The side the bubbles of a run touch on: right for the user's own, left for the others.
    val shape = if (item.mine) {
        RoundedCornerShape(big, if (item.joinsPrevious) small else big, if (item.joinsNext) small else big, big)
    } else {
        RoundedCornerShape(if (item.joinsPrevious) small else big, big, big, if (item.joinsNext) small else big)
    }
    // An older quote at the start of the text is shown as the reply it was meant to be, and leaves the text.
    val text = message.shownText(if (answer != null && message.replyTo == null && legacyQuotes) ChatReplies.legacyQuoteIn(message)?.text ?: message.text else message.text)
    val react = stringResource(R.string.chat_react)
    val cards = !message.deleted && message.previews.isNotEmpty()
    // Nothing but a link: a tap anywhere on the block opens it.
    val link = message.previews.singleOrNull()?.url?.takeIf { cards && ChatLinkPreviewRules.isOnlyLink(text) }
    val uri = LocalUriHandler.current
    val media = if (cards) Modifier.fillMaxWidth() else Modifier.width(MEDIA_WIDTH)
    Row(
        Modifier.fillMaxWidth().padding(top = if (item.joinsPrevious) 2.dp else 10.dp),
        horizontalArrangement = if (item.mine) Arrangement.End else Arrangement.Start,
        verticalAlignment = Alignment.Bottom,
    ) {
        // In a post, replies carry no picture nor initials: the name and the date only.
        if (!item.mine && !state.inPostsChannel) {
            // Others' messages: their photo (or initial) beside the last bubble of a run, the room kept on the others.
            Box(Modifier.width(38.dp)) {
                // Opened from a notification, it may still prove to be a posts channel, which shows nobody's picture: wait.
                if (item.showTime && state.kindResolved) {
                    ChatAvatar(initialOf(message.authorName), size = 24, photoPath = message.authorId?.let { state.photos[it] }, glyph = if (message.fromBot) BotIcons.Bot else null)
                }
            }
        }
        Column(horizontalAlignment = if (item.mine) Alignment.End else Alignment.Start) {
            if (item.showAuthor) {
                Row(Modifier.padding(start = 12.dp, bottom = 3.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        message.authorName,
                        style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                        color = colors.ink2,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    if (message.fromBot) BotBadge(Modifier.testTag("botBadge-${message.id}"))
                }
            }
            Column(
                // With a link's preview the message is one block of one width, whatever the length of its text.
                (if (cards) Modifier.width(BUBBLE_WIDTH) else Modifier.widthIn(max = BUBBLE_WIDTH)).clip(shape).background(if (item.mine) colors.primary else colors.surface2)
                    .then(if (flashed) Modifier.border(2.dp, colors.info, shape) else Modifier)
                    .then(
                        // A deleted message takes no reaction and offers nothing.
                        if (message.deleted) Modifier else Modifier.combinedClickable(onClick = { link?.let { runCatching { uri.openUri(it) } } }, onLongClick = { onReact(message.id) })
                            .semantics { customActions = listOf(CustomAccessibilityAction(react) { onReact(message.id); true }) },
                    ),
            ) {
                val ink = if (item.mine) colors.onPrimary else colors.ink
                if (answer != null && !message.deleted) ReplyQuote(answer, item.mine, actions::openOriginal)
                if (message.deleted) {
                    Text(
                        stringResource(R.string.chat_message_deleted),
                        style = TextStyle(fontSize = 15.sp, fontStyle = FontStyle.Italic),
                        color = ink.copy(alpha = 0.7f),
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp).testTag("deleted-${message.id}"),
                    )
                }
                if (!message.deleted) message.attachments.forEach { attachment ->
                    val voice = attachment.voice
                    if (voice != null) {
                        val author = if (item.mine) stringResource(R.string.chat_you) else message.authorName
                        VoiceNote(message.id, attachment, voice, author, ink, state.summaries[attachment.id], actions)
                    } else if (attachment.inlinePicture) {
                        InlinePicture(attachment, onView, media, onOpenElsewhere = actions::open)
                    } else {
                        FileCard(attachment, ink, opening = state.opening == attachment.id, media) { actions.open(attachment) }
                    }
                }
                if (!message.deleted) message.gifs.forEach { gif -> GifPicture(gif, onView, media) }
                if (!message.deleted && (text.isNotEmpty() || message.card != null)) {
                    Column(Modifier.padding(horizontal = 14.dp, vertical = 9.dp)) {
                        val emojiSize = if (message.fromBot || message.card != null) EmojiSize.Ordinary else emojiSizeOf(text)
                        if (text.isNotEmpty() && message.fromBot) {
                            Text(linkified(text), style = TextStyle(fontSize = 16.sp, lineHeight = 21.sp))
                        } else if (emojiSize != EmojiSize.Ordinary) {
                            EmojiOnlyText(text, emojiSize)
                            if (message.editedAt != null) Text(editedLabel(message), style = TextStyle(fontSize = 11.sp), color = ink.copy(alpha = 0.7f))
                        } else if (text.isNotEmpty() && state.postId != null) {
                            // The replies of a post are Markdown, as the post is; an ordinary thread is plain text.
                            MarkdownView(text, ink, linkInk = if (item.mine) ink else colors.info)
                            if (message.editedAt != null) Text(editedLabel(message), style = TextStyle(fontSize = 11.sp), color = ink.copy(alpha = 0.7f))
                        } else if (text.isNotEmpty()) {
                            Text(editedText(text, message.editedAt != null, ink, editedLabel(message)), style = TextStyle(fontSize = 16.sp, lineHeight = 21.sp))
                        }
                        message.card?.let { CardBody(it, ink) }
                    }
                }
                if (cards) LinkPreviewCards(message, state.myId, actions, onLongPress = { onReact(message.id) }, ink = ink)
            }
            if (!message.deleted && message.reactions.isNotEmpty()) {
                ReactionChips(message, item.mine, onNames = onNames) { emoji -> actions.toggleReaction(message.id, emoji) }
            }
            if (item.showTime && item.time != null) {
                Text(
                    clockText(item.time, h24),
                    style = TextStyle(fontSize = 11.sp),
                    color = colors.ink3,
                    modifier = Modifier.padding(top = 3.dp, start = 12.dp, end = 12.dp),
                )
            }
        }
    }
}

/** Shown in the thread; a picture too heavy for it is a file like any other. */
internal val ChatAttachment.inlinePicture: Boolean get() = inline && !missing && size <= MAX_PICTURE_BYTES

/** A PNG, JPEG, GIF or WebP of a message, at its own proportions; a tap opens it full screen. */
@Composable
internal fun InlinePicture(attachment: ChatAttachment, onView: (String) -> Unit, modifier: Modifier = Modifier.width(MEDIA_WIDTH), onOpenElsewhere: (ChatAttachment) -> Unit = {}) {
    val colors = PlimailTheme.colors
    val width = attachment.width ?: 0
    val height = attachment.height ?: 0
    val ratio = if (width > 0 && height > 0) width.toFloat() / height else 4f / 3f
    val description = stringResource(R.string.chat_image, attachment.filename)
    // Too large to be drawn: the note says so, and a tap hands the file to an app that can show or save it.
    var refused by androidx.compose.runtime.remember(attachment.url) { androidx.compose.runtime.mutableStateOf(false) }
    val elsewhere = stringResource(R.string.chat_image_open_elsewhere)
    ChatImage(
        attachment.url,
        modifier.aspectRatio(ratio.coerceIn(0.5f, 2.2f)).background(colors.surfaceRaised)
            .clickable(role = if (refused) Role.Button else Role.Image, onClickLabel = if (refused) elsewhere else description) {
                if (refused) onOpenElsewhere(attachment) else onView(attachment.url)
            }.testTag("picture-${attachment.id}"),
        animate = true,
        contentDescription = description,
        onRefused = { refused = true },
    )
}

/** A GIF link of the text, shown from the server's proxy. */
@Composable
internal fun GifPicture(gif: ChatGifLink, onView: (String) -> Unit, modifier: Modifier = Modifier.width(MEDIA_WIDTH)) {
    val colors = PlimailTheme.colors
    val description = stringResource(R.string.chat_gif)
    ChatImage(
        gif.src,
        modifier.aspectRatio(4f / 3f).background(colors.surfaceRaised)
            .clickable(role = Role.Image, onClickLabel = description) { onView(gif.src) }.testTag("gif"),
        contentScale = ContentScale.Fit,
        animate = true,
        contentDescription = description,
    )
}

/**
 * Any other file: its name and size on a card; a tap downloads it and offers it to the apps that can open it. Of one the
 * server lost in a restore, only the name is left, and the card says so.
 */
@Composable
internal fun FileCard(attachment: ChatAttachment, ink: androidx.compose.ui.graphics.Color, opening: Boolean, modifier: Modifier = Modifier.width(MEDIA_WIDTH), onClick: () -> Unit) {
    Row(
        modifier.then(if (attachment.missing) Modifier else Modifier.clickable(role = Role.Button, onClick = onClick)).padding(horizontal = 14.dp, vertical = 10.dp).testTag("file-${attachment.id}"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Box(Modifier.size(36.dp).clip(CircleShape).background(ink.copy(alpha = 0.12f)), contentAlignment = Alignment.Center) {
            if (opening) {
                CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = ink)
            } else {
                Icon(Symbols.AttachFile, contentDescription = null, tint = ink, modifier = Modifier.size(20.dp))
            }
        }
        Column(Modifier.weight(1f)) {
            Text(attachment.filename, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium), color = ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(if (attachment.missing) stringResource(R.string.chat_file_missing) else sizeText(attachment.size), style = TextStyle(fontSize = 12.sp), color = ink.copy(alpha = 0.7f))
        }
    }
}

/** 1,2 Mo, 340 Ko, 12 o: the size as the mail's attachments say it. */
internal fun sizeText(bytes: Long): String = when {
    bytes >= 1_000_000 -> "${oneDecimal(bytes / 1_000_000.0)} ${byteUnits().mega}"
    bytes >= 1_000 -> "${(bytes / 1_000.0).toLong().coerceAtLeast(1)} ${byteUnits().kilo}"
    else -> "$bytes ${byteUnits().bytes}"
}

/** The emoji on a message, each with its count: a tap adds the user's own or takes it off. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ReactionChips(message: ChatMessage, mine: Boolean, onNames: (ChatReaction) -> Unit, onToggle: (String) -> Unit) {
    val colors = PlimailTheme.colors
    FlowRow(
        Modifier.widthIn(max = BUBBLE_WIDTH).padding(top = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp, if (mine) Alignment.End else Alignment.Start),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        message.reactions.forEach { r ->
            val description = stringResource(R.string.chat_reaction_description, r.emoji, r.count)
            Row(
                Modifier.heightIn(min = 30.dp).clip(RoundedCornerShape(15.dp))
                    .background(if (r.me) colors.selected else colors.surface2)
                    .border(1.dp, if (r.me) colors.info else colors.line, RoundedCornerShape(15.dp))
                    // A tap adds or takes off the user's own; a long press says who put it.
                    .combinedClickable(role = Role.Button, onLongClick = { onNames(r) }) { onToggle(r.emoji) }
                    .semantics { contentDescription = description; selected = r.me }
                    .padding(horizontal = 9.dp).testTag("reaction-${r.emoji}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(r.emoji, style = TextStyle(fontSize = 14.sp))
                Text(r.count.toString(), style = TextStyle(fontSize = 13.sp, fontWeight = if (r.me) FontWeight.SemiBold else FontWeight.Normal), color = if (r.me) colors.ink else colors.ink2)
            }
        }
    }
}

/** The six emoji of a long press, then « + » for the rest; the ones the user put are marked. */
internal val QUICK_EMOJI = listOf("👍", "❤️", "😂", "😮", "😢", "🙏")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ReactionSheet(message: ChatMessage, onPick: (String) -> Unit, onMore: () -> Unit, onReply: (() -> Unit)? = null, onEdit: (() -> Unit)?, onDelete: (() -> Unit)?, onDismiss: () -> Unit) {
    val colors = PlimailTheme.colors
    val clipboard = LocalClipboardManager.current
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.surfaceRaised,
    ) {
        Column(Modifier.navigationBarsPadding().padding(bottom = 16.dp).testTag("reactionSheet")) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                QUICK_EMOJI.forEach { emoji ->
                    val mine = message.reactions.any { it.emoji == emoji && it.me }
                    Box(
                        Modifier.size(Size.touch).clip(CircleShape).background(if (mine) colors.selected else androidx.compose.ui.graphics.Color.Transparent)
                            .clickable(role = Role.Button) { onPick(emoji) }.semantics { contentDescription = emoji }.testTag("quick-$emoji"),
                        contentAlignment = Alignment.Center,
                    ) { Text(emoji, style = TextStyle(fontSize = 26.sp)) }
                }
                val more = stringResource(R.string.chat_react_more)
                Box(
                    Modifier.size(Size.touch).clip(CircleShape).background(colors.surface2).clickable(role = Role.Button, onClick = onMore)
                        .semantics { contentDescription = more }.testTag("moreEmoji"),
                    contentAlignment = Alignment.Center,
                ) { Icon(Symbols.Add, contentDescription = null, tint = colors.ink, modifier = Modifier.size(22.dp)) }
            }
            if (onReply != null) SheetAction(Symbols.Reply, stringResource(R.string.chat_reply), "replyMessage", onReply)
            if (message.text.isNotBlank()) {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = Size.touch).clickable(role = Role.Button) { clipboard.setText(AnnotatedString(message.text)); onDismiss() }
                        .padding(horizontal = 20.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Icon(Symbols.ContentCopy, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp))
                    Text(stringResource(R.string.chat_copy), style = TextStyle(fontSize = 15.sp), color = colors.ink)
                }
            }
            if (onEdit != null) SheetAction(Symbols.Edit, stringResource(R.string.chat_edit), "editMessage", onEdit)
            if (onDelete != null) SheetAction(Symbols.Delete, stringResource(R.string.chat_delete), "deleteMessage", onDelete, destructive = true)
        }
    }
}

@Composable
internal fun SheetAction(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, tag: String, onClick: () -> Unit, destructive: Boolean = false) {
    val colors = PlimailTheme.colors
    val tint = if (destructive) colors.warningInk else colors.ink
    Row(
        Modifier.fillMaxWidth().heightIn(min = Size.touch).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 20.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(icon, contentDescription = null, tint = if (destructive) tint else colors.ink2, modifier = Modifier.size(20.dp))
        Text(label, style = TextStyle(fontSize = 15.sp), color = tint)
    }
}

/** The text of a bubble, with « (modifié) » small after it once its author changed it. */
internal fun editedText(text: String, edited: Boolean, ink: androidx.compose.ui.graphics.Color, label: String) = buildAnnotatedString {
    withStyle(SpanStyle(color = ink)) { append(text) }
    if (edited) withStyle(SpanStyle(color = ink.copy(alpha = 0.6f), fontSize = 12.sp)) { append(" ($label)") }
}

/** « modifié », or « modifié par <name> » when somebody else than the author made the last change. */
@Composable
internal fun editedLabel(message: ChatMessage): String =
    message.editedBy?.let { stringResource(R.string.chat_edited_by, it.name) } ?: stringResource(R.string.chat_edited)

/** Who put an emoji: « Claire, Julien et 3 autres », the server sending the first ten. */
@Composable
internal fun ReactorsDialog(reaction: ChatReaction, onDismiss: () -> Unit) {
    val colors = PlimailTheme.colors
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(reaction.emoji, style = TextStyle(fontSize = 28.sp)) },
        text = { Text(reactorsText(reaction), color = colors.ink, modifier = Modifier.testTag("reactors")) },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.chat_close)) } },
    )
}

@Composable
private fun reactorsText(reaction: ChatReaction): String {
    val names = reaction.users.map { it.name }
    val more = (reaction.count - names.size).coerceAtLeast(0)
    return when {
        names.isEmpty() -> pluralStringResource(R.plurals.chat_reactors_count, reaction.count, reaction.count)
        more == 0 -> reactorNames(names, stringResource(R.string.chat_and))
        else -> reactorNames(names, null) + " " + pluralStringResource(R.plurals.chat_reactors_more, more, more)
    }
}

/** « Claire », « Claire et Julien », « Claire, Julien et Omar ». */
internal fun reactorNames(names: List<String>, and: String?): String = when {
    names.size <= 1 || and == null -> names.joinToString(", ")
    else -> names.dropLast(1).joinToString(", ") + " $and " + names.last()
}

/** The rest of the emoji: a grid of the common ones, enough to react without a picker library. */
internal val MORE_EMOJI = (
    "😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 🤗 🤔 🤨 😐 😑 😶 🙄 😏 😬 😌 😔 😴 🤒 🤕 🥳 😎 🤓 😕 😟 🙁 😮 😲 😳 🥺 😢 😭 😱 😖 😞 😤 😡 😠 🤯 " +
        "👍 👎 👏 🙌 👐 🤝 🙏 💪 👌 ✌️ 🤞 🤟 🤘 👈 👉 👆 👇 ✋ 👋 " +
        "❤️ 🧡 💛 💚 💙 💜 🖤 💔 💕 💯 ✨ 🔥 ⭐ 🎉 🎊 🎁 🏆 ✅ ❌ ⚠️ ❓ ❗ 👀 💡 📌 📎 ☕ 🍕 🍺 🚀"
    ).split(' ')

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun EmojiSheet(onPick: (String) -> Unit, onDismiss: () -> Unit) {
    val colors = PlimailTheme.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.surfaceRaised,
    ) {
        Text(
            stringResource(R.string.chat_emoji_title),
            style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
            color = colors.ink,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp).semantics { heading() },
        )
        LazyVerticalGrid(
            GridCells.Adaptive(48.dp),
            Modifier.fillMaxWidth().heightIn(max = 420.dp).navigationBarsPadding().testTag("emojiGrid"),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
        ) {
            gridItems(MORE_EMOJI) { emoji ->
                Box(
                    Modifier.size(Size.touch).clickable(role = Role.Button) { onPick(emoji) }.semantics { contentDescription = emoji },
                    contentAlignment = Alignment.Center,
                ) { Text(emoji, style = TextStyle(fontSize = 26.sp)) }
            }
        }
    }
}

/** « GIF »: a search field and a grid of results (the trending ones at first), a tap sends the GIF. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun GifSheet(gif: GifUiState, actions: ChatThreadActions) {
    val colors = PlimailTheme.colors
    var query by remember { mutableStateOf(gif.query) }
    // The search runs once the typing pauses; the first read (the trending GIFs) is the view model's own.
    LaunchedEffect(query) {
        if (query != gif.query) {
            kotlinx.coroutines.delay(350)
            actions.searchGifs(query)
        }
    }
    ModalBottomSheet(
        onDismissRequest = actions::closeGifs,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = colors.surfaceRaised,
    ) {
        Column(Modifier.fillMaxWidth().heightIn(min = 320.dp, max = 560.dp).navigationBarsPadding().testTag("gifSheet")) {
            SearchField(query, stringResource(R.string.chat_gif_search), "gifSearch") { query = it }
            Box(Modifier.weight(1f).fillMaxWidth().padding(top = 8.dp)) {
                when {
                    gif.error != null && gif.gifs.isEmpty() -> ChatEmpty(stringResource(gif.error.message), Symbols.Warning, retry = { actions.searchGifs(query) })
                    gif.loading && gif.gifs.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 2.dp, color = colors.ink2)
                    }
                    gif.gifs.isEmpty() -> ChatEmpty(stringResource(R.string.chat_gif_none), Symbols.Search)
                    else -> {
                        val grid = rememberLazyGridState()
                        LazyVerticalGrid(
                            GridCells.Fixed(2),
                            Modifier.fillMaxSize(),
                            state = grid,
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            gridItems(gif.gifs, key = { it.id }) { item ->
                                val ratio = (item.width.toFloat() / item.height).coerceIn(0.7f, 2f)
                                ChatImage(
                                    item.previewSrc,
                                    Modifier.fillMaxWidth().aspectRatio(ratio).clip(RoundedCornerShape(10.dp)).background(colors.surface2)
                                        .clickable(role = Role.Button, onClickLabel = item.title.ifBlank { null }) { actions.sendGif(item) },
                                    maxPx = 320,
                                    contentDescription = item.title.ifBlank { null },
                                )
                                if (item == gif.gifs.last()) LaunchedEffect(gif.gifs.size) { actions.moreGifs() }
                            }
                        }
                    }
                }
            }
            Text(
                stringResource(R.string.chat_gif_powered),
                style = TextStyle(fontSize = 12.sp),
                color = colors.ink3,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
            )
        }
    }
}

/** A picture or GIF over the whole screen; a tap, or back, closes it. */
@Composable
internal fun FullImage(path: String, onClose: () -> Unit) {
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.Black).clickable(onClick = onClose).testTag("fullImage"), contentAlignment = Alignment.Center) {
            ChatImage(path, Modifier.fillMaxSize(), contentScale = ContentScale.Fit, animate = true, maxPx = 2048)
            // On a ground of its own: a white picture does not hide it.
            RoundIconButton(Symbols.Close, stringResource(R.string.chat_close), onClose, Modifier.align(Alignment.TopStart).statusBarsPadding().padding(8.dp).testTag("fullImageClose"))
        }
    }
}

/** The card of a webhook message: its title and its label and value lines. */
@Composable
internal fun CardBody(card: ChatCard, ink: androidx.compose.ui.graphics.Color, showTitle: Boolean = true) {
    val colors = PlimailTheme.colors
    Column(Modifier.padding(top = 6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        val dot = when (card.status) {
            "ok" -> colors.signal
            "warn" -> colors.advisory
            "bad" -> colors.warning
            else -> null
        }
        if (showTitle && (card.title != null || dot != null)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (dot != null) Box(Modifier.size(8.dp).background(dot, CircleShape))
                card.title?.let { Text(it, style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold), color = ink) }
            }
        }
        card.fields.forEach {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(it.label, style = TextStyle(fontSize = 13.sp), color = ink.copy(alpha = 0.7f))
                Text(linkified(it.value), style = TextStyle(fontSize = 13.sp), color = ink)
            }
        }
    }
}

@Composable
private fun Composer(state: ChatThreadUiState, actions: ChatThreadActions) {
    val colors = PlimailTheme.colors
    var attach by remember { mutableStateOf(false) }
    // A post being written shows its title line once the user is in the composer (or has written something), as on the web.
    var titleFocus by remember { mutableStateOf(false) }
    var bodyFocus by remember { mutableStateOf(false) }
    val withTitle = state.postsList && (titleFocus || bodyFocus || state.postTitle.isNotEmpty() || state.draft.isNotEmpty() || state.attachments.isNotEmpty())
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(ChatThreadUiState.ATTACHMENTS_MAX)) { uris ->
        if (uris.isNotEmpty()) actions.addFiles(uris.map { it.toString() })
    }
    val documents = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) actions.addFiles(uris.map { it.toString() })
    }
    Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
        RowDivider()
        if (state.editing != null) EditBanner(actions)
        state.replyBar?.takeIf { state.editing == null && !state.inPosts }?.let { ReplyBar(it, actions::cancelReply) }
        if (state.attachments.isNotEmpty() && state.editing == null) PendingStrip(state.attachments, actions)
        if (state.recorder is RecorderState.Recording || state.recorder is RecorderState.Recorded) {
            RecorderBar(state, actions)
            return@Column
        }
        if (withTitle) {
            val titleHint = stringResource(R.string.chat_post_title)
            Box(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp)) {
                if (state.postTitle.isEmpty()) Text(titleHint, style = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold), color = colors.ink2)
                BasicTextField(
                    value = state.postTitle,
                    onValueChange = actions::onPostTitle,
                    textStyle = TextStyle(fontSize = 16.sp, fontWeight = FontWeight.SemiBold, color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    modifier = Modifier.fillMaxWidth().onFocusChanged { titleFocus = it.isFocused }.testTag("postTitleInput").semantics { contentDescription = titleHint },
                )
            }
        }
        Row(
            Modifier.fillMaxWidth().padding(start = 4.dp, end = 12.dp, top = 8.dp, bottom = 8.dp),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            val attachLabel = stringResource(R.string.chat_attach)
            if (state.editing == null) Box {
                Box(
                    Modifier.size(Size.touch).clip(CircleShape).clickable(role = Role.Button, onClickLabel = attachLabel) { attach = true }
                        .semantics { contentDescription = attachLabel }.testTag("attachButton"),
                    contentAlignment = Alignment.Center,
                ) { Icon(Symbols.AttachFile, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp)) }
                ThemedMenu(
                    expanded = attach,
                    onDismiss = { attach = false },
                    sections = listOf(
                        listOf(
                            MenuAction(stringResource(R.string.chat_attach_photo), Symbols.Image) {
                                photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                            },
                            MenuAction(stringResource(R.string.chat_attach_file), Symbols.Folder) { documents.launch(arrayOf("*/*")) },
                        ),
                    ),
                )
            }
            if (state.features.gifs && state.editing == null && !state.inPosts) {
                val gifLabel = stringResource(R.string.chat_gif)
                Box(
                    Modifier.size(Size.touch).clip(CircleShape).clickable(role = Role.Button, onClick = actions::openGifs)
                        .semantics { contentDescription = gifLabel }.testTag("gifButton"),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(Modifier.border(1.5.dp, colors.ink2, RoundedCornerShape(6.dp)).padding(horizontal = 5.dp, vertical = 2.dp)) {
                        Text("GIF", style = TextStyle(fontSize = 11.sp, fontWeight = FontWeight.Bold), color = colors.ink2)
                    }
                }
            }
            val hint = stringResource(if (state.postsList) R.string.chat_posts_compose_hint else R.string.chat_compose_hint)
            Box(
                Modifier.weight(1f).padding(start = 4.dp, end = 4.dp).heightIn(min = 44.dp).clip(RoundedCornerShape(22.dp)).background(colors.surface2)
                    .padding(horizontal = 16.dp, vertical = 10.dp),
                contentAlignment = Alignment.CenterStart,
            ) {
                if (state.draft.isEmpty()) Text(hint, style = TextStyle(fontSize = 16.sp), color = colors.ink2)
                BasicTextField(
                    value = state.draft,
                    onValueChange = actions::onDraft,
                    textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    maxLines = 6,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    modifier = Modifier.fillMaxWidth().onFocusChanged { bodyFocus = it.isFocused }.testTag("chatInput").semantics { contentDescription = hint },
                )
            }
            // Nothing to send and not editing: the microphone takes the place of the send button (not in a post: no voice there).
            if (state.editing == null && state.draft.isEmpty() && state.attachments.isEmpty() && !state.sending && !state.inPosts) {
                MicButton(actions)
                return@Row
            }
            val send = stringResource(if (state.editing != null) R.string.chat_edit_save else R.string.chat_send)
            val enabled = state.canSend
            if (withTitle) {
                // « Publier »: always pressable, it says what is missing.
                val publish = stringResource(R.string.chat_publish)
                Box(
                    Modifier.heightIn(min = Size.touch).clip(RoundedCornerShape(22.dp)).background(if (enabled) colors.primary else colors.surface2)
                        .clickable(enabled = enabled, role = Role.Button, onClick = actions::send).padding(horizontal = 16.dp)
                        .semantics { contentDescription = publish }.testTag("publishButton"),
                    contentAlignment = Alignment.Center,
                ) {
                    if (state.sending) {
                        CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2)
                    } else {
                        Text(publish, style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold), color = if (enabled) colors.onPrimary else colors.ink3)
                    }
                }
                return@Row
            }
            Box(
                Modifier.size(Size.touch).clip(CircleShape).background(if (enabled) colors.primary else colors.surface2)
                    .clickable(enabled = enabled, role = Role.Button, onClick = actions::send)
                    .semantics { contentDescription = send }.testTag("chatSendButton"),
                contentAlignment = Alignment.Center,
            ) {
                if (state.sending) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.ink2)
                } else {
                    Icon(if (state.editing != null) Symbols.Check else Symbols.ArrowUpward, contentDescription = null, tint = if (enabled) colors.onPrimary else colors.ink3, modifier = Modifier.size(22.dp))
                }
            }
        }
    }
}

/** « Modifier le message »: the composer holds the text of one of the user's messages, a cross gives it back its draft. */
@Composable
private fun EditBanner(actions: ChatThreadActions) {
    val colors = PlimailTheme.colors
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp).testTag("editBanner"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(Symbols.Edit, contentDescription = null, tint = colors.info, modifier = Modifier.size(18.dp))
        Text(stringResource(R.string.chat_edit_banner), style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.Medium), color = colors.ink, modifier = Modifier.weight(1f))
        val cancel = stringResource(R.string.chat_edit_cancel)
        Box(
            Modifier.size(Size.touch).clickable(role = Role.Button, onClick = actions::cancelEdit).semantics { contentDescription = cancel }.testTag("editCancel"),
            contentAlignment = Alignment.Center,
        ) { Icon(Symbols.Close, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp)) }
    }
}

/** The files picked for the next message, each with its progress and a cross to take it off. */
@Composable
private fun PendingStrip(attachments: List<PendingAttachment>, actions: ChatThreadActions) {
    val colors = PlimailTheme.colors
    LazyRow(
        Modifier.fillMaxWidth().padding(top = 8.dp).testTag("pending"),
        contentPadding = PaddingValues(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        items(attachments, key = { it.key }) { a ->
            val remove = stringResource(R.string.chat_attach_remove)
            Box(Modifier.size(width = if (a.isImage) 76.dp else 150.dp, height = 76.dp).padding(top = 6.dp, end = 6.dp)) {
                Box(Modifier.fillMaxSize().clip(RoundedCornerShape(12.dp)).background(colors.surface2), contentAlignment = Alignment.Center) {
                    if (a.isImage) {
                        ChatImage(a.uri, Modifier.fillMaxSize(), local = true, maxPx = 256, contentDescription = a.name)
                    } else {
                        Row(Modifier.padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Symbols.AttachFile, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(20.dp))
                            Column {
                                Text(a.name, style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Medium), color = colors.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                Text(sizeText(a.size), style = TextStyle(fontSize = 11.sp), color = colors.ink2)
                            }
                        }
                    }
                    if (a.uploading) {
                        val label = stringResource(R.string.chat_attach_uploading)
                        Box(Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.Black.copy(alpha = 0.35f)).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
                            if (a.progress > 0f) {
                                CircularProgressIndicator(progress = { a.progress }, modifier = Modifier.size(26.dp), strokeWidth = 2.5.dp, color = androidx.compose.ui.graphics.Color.White)
                            } else {
                                CircularProgressIndicator(Modifier.size(26.dp), strokeWidth = 2.5.dp, color = androidx.compose.ui.graphics.Color.White)
                            }
                        }
                    }
                    if (a.failed) {
                        val label = stringResource(R.string.chat_attach_failed)
                        Box(Modifier.fillMaxSize().background(colors.surface2.copy(alpha = 0.8f)).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
                            Icon(Symbols.Warning, contentDescription = null, tint = colors.warningInk, modifier = Modifier.size(24.dp))
                        }
                    }
                }
                Box(
                    Modifier.align(Alignment.TopEnd).size(22.dp).clip(CircleShape).background(colors.ink).clickable(role = Role.Button) { actions.removeAttachment(a.key) }
                        .semantics { contentDescription = remove }.testTag("removeAttachment-${a.key}"),
                    contentAlignment = Alignment.Center,
                ) { Icon(Symbols.Close, contentDescription = null, tint = colors.canvas, modifier = Modifier.size(14.dp)) }
            }
        }
    }
}

/** The words of the confirmation, as the web says them. */
@Composable
private fun deleteBody(prompt: ChatDeletePrompt): String = when (prompt) {
    ChatDeletePrompt.Message -> stringResource(R.string.chat_delete_body)
    ChatDeletePrompt.Post -> stringResource(R.string.chat_delete_post_body)
    is ChatDeletePrompt.PostWithReplies -> when (prompt.replies) {
        0 -> stringResource(R.string.chat_delete_post_empty_body)
        1 -> stringResource(R.string.chat_delete_post_one_reply_body)
        else -> stringResource(R.string.chat_delete_post_replies_body, prompt.replies)
    }
    ChatDeletePrompt.Reply -> stringResource(R.string.chat_delete_reply_body)
}
