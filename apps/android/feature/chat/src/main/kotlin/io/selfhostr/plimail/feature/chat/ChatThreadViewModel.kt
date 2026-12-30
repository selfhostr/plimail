package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.network.ApiException
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import io.selfhostr.plimail.feature.rooms.BotTicks
import io.selfhostr.plimail.feature.rooms.ChatLive
import io.selfhostr.plimail.feature.rooms.LiveEvent
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import io.selfhostr.plimail.core.ui.ChatFocus
import java.io.File
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import javax.inject.Inject
import kotlinx.coroutines.withContext

/**
 * A file picked for the next message. It uploads as soon as it is picked ([progress] 0..1), is [uploaded] once the
 * server holds it, and [failed] when that did not work: it must then be removed, or the message cannot go.
 */
data class PendingAttachment(
    val key: Long,
    val uri: String,
    val name: String,
    val mime: String,
    val size: Long,
    val progress: Float = 0f,
    val uploaded: ChatAttachment? = null,
    val failed: Boolean = false,
) {
    val isImage: Boolean get() = mime.startsWith("image/")
    val uploading: Boolean get() = uploaded == null && !failed
}

/** The GIF sheet: the search, its results (the trending ones for an empty search) and where the next page starts. */
data class GifUiState(
    val query: String = "",
    val gifs: List<ChatGif> = emptyList(),
    val loading: Boolean = true,
    val nextOffset: Int? = null,
    val error: ChatError? = null,
)

/** A summary being made ([loading]) or that did not come ([error]), under its voice note. */
data class SummaryProgress(val loading: Boolean = false, val error: ChatError? = null)

/** A file downloaded to the cache, for the app that opens it. */
data class DownloadedFile(val file: File, val mime: String, val name: String)

/** The editor of an open post: the two fields (the title only when the server gives it back), and what happened on save. */
data class PostEdit(
    val title: String,
    val text: String,
    val titleEditable: Boolean,
    /** The `editedAt` the editor opened (null: never edited), sent so that a change in between is caught. */
    val openedEditedAt: String?,
    val saving: Boolean = false,
    val problem: PublishProblem? = null,
    val error: ChatError? = null,
    /** The post as it is now, when someone changed it since the editor opened: the user chooses. */
    val newer: ChatMessage? = null,
    /** What the editor opened with: Back or Cancel closes at once when nothing differs, and asks first when it does. */
    val originalTitle: String = title,
    val originalText: String = text,
    /** « Abandonner les modifications ? » is on screen. */
    val confirmDiscard: Boolean = false,
) {
    /** The user changed something (the title only counts where it can be edited). */
    val changed: Boolean get() = text != originalText || (titleEditable && title != originalTitle)
}

private enum class BotEvent { Bots, Edited }

/** No socket: for a screen built without one. */
internal object NoBotTicks : BotTicks {
    override fun botTicks(): kotlinx.coroutines.flow.Flow<Unit> = emptyFlow()

    override fun edits(): kotlinx.coroutines.flow.Flow<String> = emptyFlow()
}

/** No socket for the open conversation: no one is seen typing, nothing is said. */
internal object NoChatLive : ChatLive {
    override fun events(): kotlinx.coroutines.flow.Flow<LiveEvent> = emptyFlow()

    override fun sendTyping(conversationId: String, parentId: String?): Boolean = false
}

/** Where "Aller dans #bots" goes: the channel, and the text it takes along. */
data class BotChannelTarget(val id: String, val name: String)

/** What a conversation screen shows: the thread, the posts of a posts channel, or one post with its replies. */
enum class ThreadMode { Thread, PostList, Post }

data class ChatThreadUiState(
    /** The conversation's id (for [isBotChannel]). */
    val conversationId: String = "",
    val title: String = "",
    val direct: Boolean = false,
    val myId: String? = null,
    /** The other person of a direct message, once known: their photo and status show in the bar. */
    val peerId: String? = null,
    /** Oldest first. */
    val messages: List<ChatMessage> = emptyList(),
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    /** Older messages exist: reading up to the top asks for them. */
    val hasMore: Boolean = false,
    val loadingMore: Boolean = false,
    val draft: String = "",
    val sending: Boolean = false,
    val attachments: List<PendingAttachment> = emptyList(),
    val features: ChatFeatures = ChatFeatures(),
    /** The voice recorder of the composer: nothing, a take being made, or one to listen to, send or delete. */
    val recorder: RecorderState = RecorderState.Idle,
    /** The recorded note is going to the server. */
    val voiceSending: Boolean = false,
    /** The summary being asked, or that failed, by attachment id. */
    val summaries: Map<String, SummaryProgress> = emptyMap(),
    val gif: GifUiState? = null,
    val photos: Map<String, String> = emptyMap(),
    val presence: Map<String, ChatStatus> = emptyMap(),
    /** The members of the conversation by id, for the job title and custom status of the other person. */
    val people: Map<String, ChatMember> = emptyMap(),
    /** The message being edited: the composer holds its text and sending saves it. */
    val editing: String? = null,
    /** The attachment being downloaded to be opened. */
    val opening: String? = null,
    val toOpen: DownloadedFile? = null,
    /** False while a conversation opened from a notification has not said whether it is a group. */
    val kindResolved: Boolean = true,
    /** The load failed and nothing is shown. */
    val error: ChatError? = null,
    /** A send, or an older page, failed: a line over the composer, the draft kept. */
    val notice: ChatError? = null,
    /**
     * The first message that came while the connection was cut, or the app away (the line « Nouveaux messages » goes above
     * it), and how many from others since. Null and 0 once the reader has seen them.
     */
    val newFrom: String? = null,
    val newCount: Int = 0,
    /** The bots of the organisation and their commands (empty for an older server or when there are none). */
    val bots: List<ChatBot> = emptyList(),
    /** The organisation's bot channel, when the user is in it. */
    val botChannelId: String? = null,
    /** Its name (`bots`, or `bots-2`), for "Aller dans #bots". */
    val botChannelName: String = "bots",
    /** The command the user typed in a conversation that is not the bot channel: held back until they choose. */
    val misplaced: ChatBotMatch? = null,
    /** The bot channel to open with the held-back text, once asked for: the screen goes there and says so. */
    val openBotChannel: BotChannelTarget? = null,
    /** This conversation as the list knows it (its kind, creator, whether it is a posts channel): who may delete here. */
    val conversation: ChatConversation? = null,
    /** The user's own notifications and hiding choice for this conversation (the bell of the top bar); null while unknown. */
    val own: ChatConversation? = null,
    /** The default of the whole chat when the server has it; the bell marks it. */
    val usual: String? = null,
    /** The user is an organisation admin (`chat.me`). */
    val isAdmin: Boolean = false,
    /** An external user (`createChannels: false` in `chat.me`): edits only their own. */
    val external: Boolean = false,
    /** The editor of the open post, while it is open: its fields, its problems, a newer version. */
    val postEdit: PostEdit? = null,
    /** The ids of the webhooks the user made, read only where a webhook's message can be on screen and the user is no manager. */
    val mineWebhooks: Set<String> = emptySet(),
    /** This is the posts list of a posts channel (the thread's other face): [postList], the composer writes a post. */
    val postsList: Boolean = false,
    /** An open post of a posts channel: [messages] holds the post and its replies, the composer answers it. */
    val postId: String? = null,
    val postList: List<ChatPostSummary> = emptyList(),
    val postsHasMore: Boolean = false,
    val loadingMorePosts: Boolean = false,
    /** The title of the post being written. */
    val postTitle: String = "",
    /** What « Publier » says is missing. */
    val postProblem: PublishProblem? = null,
    /**
     * Which entering of the channel this is: another value each time its newest post is to be shown, wherever the list was
     * (a new screen, one brought back after the system ended the app, a notification, a post just published). The same one
     * when an open post closes: the reader finds their place again.
     */
    val visit: Long = 0,
    /** The post that was just published: the screen opens it (once). */
    val publishedPostId: String? = null,
    /** The open post's name and where its text goes on, as `chat.post` gave them. */
    val postHeading: String? = null,
    val postBodyStart: Int = 0,
    /** The open post was deleted by the user here: the screen goes back (once). */
    val postDeleted: Boolean = false,
    /** The message being answered: a bar above the field says so, and the next message carries its id (`replyTo`). */
    val replyingTo: ChatMessage? = null,
    /** Who is typing here (this conversation, or the replies of the open post), first to start first. */
    val typing: List<Typist> = emptyList(),
    /** The `seq` of a message the screen is to bring into view and mark for a moment (the original of a reply), once. */
    val focusSeq: String? = null,
    /** The page shown was read around an old message: the newest messages are not in [messages] (and nothing is marked read). */
    val detached: Boolean = false,
    val loadingNewer: Boolean = false,
    /** The conversation was deleted or left, here or on another device: nothing of it stays, the screen leaves. */
    val closed: Boolean = false,
) {
    /** The bar above the field: the message being answered as it is now (it may have been edited or deleted meanwhile). */
    internal val replyBar: ChatReplies.Shown? get() = replyingTo?.let { ChatReplies.shownAsOriginal(messages.firstOrNull { m -> m.id == it.id } ?: it) }

    internal val typingLine: TypingLine get() = ChatTyping.line(typing)

    /** « Répondre » is offered on a message of an ordinary conversation: not in a posts channel, not on a deleted one, not while editing. */
    internal fun canReply(message: ChatMessage): Boolean = editing == null && !postsList && ChatReplies.canReplyTo(message, inPostsChannel)

    val mode: ThreadMode get() = when {
        postId != null -> ThreadMode.Post
        postsList -> ThreadMode.PostList
        else -> ThreadMode.Thread
    }

    /** The open post, as the server holds it. */
    val post: ChatMessage? get() = postId?.let { id -> messages.firstOrNull { it.id == id } }

    /** What the open post's replies are (the post itself is not one). */
    val replies: List<ChatMessage> get() = if (postId == null) messages else messages.filter { it.id != postId }

    /** Posts answer and publish with their own composer: no voice, no GIF. */
    val inPosts: Boolean get() = postsList || postId != null

    /** This conversation is the bot channel: its commands are completed as the user types. */
    val isBotChannel: Boolean get() = botChannelId != null && botChannelId == conversationId

    /** The completion over the composer: only in the bot channel, never while editing. */
    val suggestions: List<ChatBotSuggestion>
        get() = if (isBotChannel && editing == null && attachments.isEmpty()) ChatBotRules.suggestions(draft, bots) else emptyList()

    val hasText: Boolean get() = draft.isNotBlank()
    val peer: ChatMember? get() = peerId?.let { people[it] }
    val canSend: Boolean
        get() = if (postsList) {
            // « Publier » stays available and says what is missing when pressed.
            !sending && attachments.none { it.uploading || it.failed } && draft.trim().length <= TEXT_MAX
        } else if (editing != null) {
            // A message with files may lose its text; any other keeps one.
            (hasText || messages.firstOrNull { it.id == editing }?.attachments?.isNotEmpty() == true) && !sending && draft.trim().length <= TEXT_MAX
        } else {
            (hasText || attachments.isNotEmpty()) && !sending && draft.trim().length <= TEXT_MAX &&
                attachments.none { it.uploading || it.failed } && notice != ChatError.DirectClosed
        }
    val tooLong: Boolean get() = draft.trim().length > TEXT_MAX

    /** In a posts channel, whichever face of it. */
    val inPostsChannel: Boolean get() = postsList || postId != null || conversation?.posts == true

    /** Whether the user may edit [message] by the contract's rule (a post: every member; a reply: its author and the admins). */
    fun canEdit(message: ChatMessage): Boolean =
        !message.deleted && !myId.isNullOrEmpty() && ChatEditRights.mayEdit(message.authorId, message.webhook, message.parentId, myId, isAdmin, external, inPostsChannel)

    /** The text of a message edited in the composer (a message or a reply, never the open post: it has its own editor). */
    fun canEditInComposer(message: ChatMessage): Boolean = canEdit(message) && message.id != postId

    /** Whether the user may edit the post of a row of the list. */
    fun canEditRow(row: ChatPostSummary): Boolean =
        !row.deleted && !myId.isNullOrEmpty() && ChatEditRights.mayEdit(row.authorId, row.webhookId != null, null, myId, isAdmin, external, true)

    /** Whether the user may edit or delete [message]: their own, not a webhook's, not already deleted. */
    fun canChange(message: ChatMessage): Boolean =
        !message.deleted && !message.webhook && message.authorId != null && message.authorId == myId && message.id != postId

    /** The confirmation of deleting [message], null when the user may not (the menu then offers nothing). */
    internal fun deletePrompt(message: ChatMessage): ChatDeletePrompt? {
        if (direct) return if (canChange(message)) ChatDeletePrompt.Message else null
        val replies = messages.count { it.parentId == message.id && !it.deleted }
        return ChatDeleteRights.prompt(message, conversation, botChannelId, myId, isAdmin, mineWebhooks, replies)
            ?: if (conversation == null && canChange(message)) ChatDeletePrompt.Message else null
    }

    /** The confirmation of deleting the post of a row of the list. */
    internal fun deletePromptFor(row: ChatPostSummary): ChatDeletePrompt? =
        ChatDeleteRights.promptForRow(row, conversation, botChannelId, myId, isAdmin, mineWebhooks)

    /** Nothing to show yet: no message, no post. */
    val blank: Boolean get() = if (postsList) postList.isEmpty() else messages.isEmpty()
    val empty: Boolean get() = !loading && error == null && blank

    companion object {
        const val TEXT_MAX = 4000
        const val ATTACHMENTS_MAX = 10
    }
}

/**
 * One conversation. The newest page is read on opening and again each time the server's socket says a message came or
 * changed ([follow]); without the socket, at each tick of the poll. It is merged by message id; older pages are
 * read when the list is scrolled to its top. Everything shown is marked read up to the newest message's `seq`.
 * Files upload as they are picked and go with the message; a picked GIF is sent as a message of its link. The user's own
 * messages can be edited (the composer takes the text) and deleted; both are answered by the message as the server holds
 * it. A push for this conversation, swallowed because it is open, asks for a reload at once ([ChatFocus]).
 */
@HiltViewModel
internal class ChatThreadViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val repository: ChatRepository,
    private val files: ChatFiles,
    val media: ChatMedia,
    captureFactory: VoiceCaptureFactory,
    val playback: VoicePlayback,
    private val botTicks: BotTicks = NoBotTicks,
    private val live: ChatLive = NoChatLive,
) : ViewModel() {
    // The fields of [ChatThreadDestination], read by name so the JVM tests need no navigation runtime.
    private val id: String = checkNotNull(handle["id"])
    private val kind: String = handle["kind"] ?: ""
    private val postId: String? = handle["postId"]
    private var openEditor: Boolean = handle["edit"] ?: false
    private val postsList: Boolean = postId == null && handle.get<Boolean>("posts") == true
    internal val conversationId: String get() = id

    private val _state = MutableStateFlow(ChatThreadUiState(conversationId = id, draft = ChatCarriedDrafts.take(id).orEmpty(), title = handle["name"] ?: "", direct = kind == KIND_DIRECT, kindResolved = kind.isNotEmpty(), postsList = postsList, postId = postId, visit = kotlin.random.Random.nextLong()))
    val state: StateFlow<ChatThreadUiState> = _state.asStateFlow()
    private var load: Job? = null
    private var older: Job? = null
    private var gifLoad: Job? = null
    private var markedSeq = 0L
    private var ticks = 0

    /** The connection was cut or the app was away: what the next read brings is new to the reader. */
    private var cut = false

    /** The members may show something else than what was read: the next load reads them again. */
    private var peopleStale = false

    /** The socket or a push asked to read again: once after the read on its way, whatever their number. */
    private val again = Channel<Unit>(Channel.CONFLATED)

    /** The socket holds: [follow] keeps the thread current, the poll rests. */
    val connected: StateFlow<Boolean> get() = live.connected
    private var resolved = false
    private var botsRead = false
    private var webhooksRead = false
    private var nextKey = 1L
    private val uploads = HashMap<Long, Job>()
    private val reacting = HashMap<String, Reacting>()
    private var draftBeforeEdit = ""

    // The open conversation on the socket (see [follow]): only while its screen is on the front.
    private var following = false
    private val typists = HashMap<String, Job>()
    private val typingThrottle = TypingThrottle()
    internal var clock: () -> Long = { System.nanoTime() / 1_000_000 }
    internal var typingExpireMs: Long = ChatTyping.EXPIRE_MS

    /** The `editedAt` the composer's edit opened, sent so that a change in between is caught; and whether the user chose to overwrite. */
    private var editExpected: String? = null
    private var editOverwrite = false
    private val recorder = VoiceRecorder(captureFactory, viewModelScope)

    init {
        // The bell of the top bar needs the conversation's settings, whatever its kind: read once, failures leave no bell.
        viewModelScope.launch {
            runCatching { repository.conversations() }.getOrNull()?.firstOrNull { it.id == id }?.let { c -> _state.update { it.copy(own = c) } }
            // It may come after the messages: an empty new channel is marked then.
            markNew()
        }
        viewModelScope.launch { repository.usualNotifications()?.let { u -> _state.update { it.copy(usual = u) } } }
        viewModelScope.launch { recorder.state.collect { r -> _state.update { it.copy(recorder = r) } } }
        viewModelScope.launch { ChatFocus.refresh.collect { if (it == id) syncSoon() } }
        if (postsList) viewModelScope.launch { ChatFocus.entered.collect { if (it == id) _state.update { s -> s.copy(visit = s.visit + 1) } } }
        // The socket is back: the line over the composer that said the connection was gone goes with it.
        // Lost: the cut begins here, not when the socket is back: the poll goes on meanwhile and often reads first.
        viewModelScope.launch {
            var held = false
            live.connected.collect {
                if (it) clearNetworkNotice() else if (held) cut = true
                held = it
            }
        }
        viewModelScope.launch {
            for (ask in again) {
                load?.join()
                sync()
                load?.join()
            }
        }
        viewModelScope.launch { repository.gone.collect { if (it == id) close() } }
        // The group's page, closed after a rename, leaves the new name for the title.
        viewModelScope.launch { handle.getStateFlow<String?>(RENAMED_KEY, null).collect { name -> if (name != null) _state.update { it.copy(title = name) } } }
    }

    /** The conversation is not the user's any more: what was read of it goes, and nothing more is read or marked. */
    private fun close() {
        following = false
        load?.cancel()
        older?.cancel()
        ChatFocus.closed(id)
        _state.update { it.copy(closed = true, messages = emptyList(), postList = emptyList(), draft = "", replyingTo = null, editing = null, loading = false, refreshing = false) }
    }

    /** Reads the list again: a conversation that left it is told by [ChatRepository.gone]. */
    private fun checkStillThere() {
        viewModelScope.launch { runCatching { repository.conversations() } }
    }

    /** « Supprimer la discussion », once confirmed: for the user only. */
    fun deleteDiscussion() {
        viewModelScope.launch {
            try {
                repository.deleteDirect(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(notice = e.toChatError(ChatError.DirectDelete)) }
            }
        }
    }

    fun sync() = if (_state.value.closed) Unit else reload(refreshing = false)

    /** « Pas de connexion au serveur » is true no more: anything that succeeded says so. The refused text stays in the field. */
    private fun clearNetworkNotice() = _state.update { if (it.notice == ChatError.Network) it.copy(notice = null) else it }

    /** The reader has seen what came meanwhile: the line and the count go. */
    fun newSeen() = _state.update { if (it.newFrom == null && it.newCount == 0) it else it.copy(newFrom = null, newCount = 0) }

    /**
     * [known] messages were there before the read that brought [incoming]: after a cut, the first of the others' new ones
     * is where the reader begins.
     */
    private fun ChatThreadUiState.withNew(known: Set<String>, incoming: List<ChatMessage>): ChatThreadUiState {
        if (!cut || known.isEmpty()) return this
        val fresh = incoming.filter { m -> m.id !in known && m.authorId != myId && (m.parentId == postId || postId != null) && !m.deleted }
        if (fresh.isEmpty()) return this
        val first = fresh.minBy { it.order }
        val keep = newFrom?.takeIf { old -> messages.any { it.id == old } }
        return copy(newFrom = keep ?: first.id, newCount = newCount + fresh.size)
    }

    private fun syncSoon() {
        again.trySend(Unit)
    }

    fun refresh() = reload(refreshing = true)

    fun retry() {
        _state.update { it.copy(loading = true, error = null) }
        reload(refreshing = false)
    }

    private fun reload(refreshing: Boolean) {
        if (postsList || postId != null) return reloadPosts(refreshing)
        // Read around an old message: the newest page would leave a hole. Pulling goes back to the newest; the poll waits.
        if (_state.value.detached) return if (refreshing) backToLatest() else Unit
        load?.cancel()
        load = viewModelScope.launch {
            if (refreshing) _state.update { it.copy(refreshing = true) }
            var read = false
            try {
                val myId = repository.myId()
                val features = repository.features()
                val page = repository.messages(id)
                _state.update {
                    // The first read says whether older messages exist; later ones only add.
                    val first = it.messages.isEmpty()
                    val known = it.messages.mapTo(HashSet()) { m -> m.id }
                    it.copy(
                        myId = myId,
                        features = features,
                        typing = page.messages.filter { m -> m.id !in known }.fold(it.typing) { list, m -> if (m.authorId != null && m.parentId == postId) forgetTypist(list, m.authorId) else list },
                        messages = mergeMessages(it.messages, page.messages),
                        hasMore = if (first) page.hasMore else it.hasMore,
                        loading = false,
                        refreshing = false,
                        error = null,
                        notice = if (it.notice == ChatError.Network) null else it.notice,
                    ).withNew(known, page.messages)
                }
                cut = false
                read = true
                markRead()
                // Who is on, who has a photo and what each shows change slowly: one read of the members every few ticks, and on a pull.
                if (ticks++ % DIRECTORY_EVERY == 0 || refreshing || peopleStale) {
                    peopleStale = false
                    // Without the socket, this is how a conversation deleted on another device is found out.
                    if (ticks > 1) checkStillThere()
                    val directory = repository.directory(id)
                    _state.update { s ->
                        // A direct message's other person is the member who is not the user.
                        val peer = if (s.direct && s.peerId == null) directory.people.keys.firstOrNull { it != myId } else s.peerId
                        s.copy(photos = directory.photos, presence = directory.presence, people = directory.people, peerId = peer)
                    }
                }
                if (!botsRead) readBots()
                readDeleteRights(myId)
                // Only a conversation opened from a notification does not know its kind.
                if (!resolved && kind.isEmpty()) resolveConversation()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The messages could not be read: those of the next read are new to the reader.
                if (!read) cut = true
                _state.update {
                    it.copy(loading = false, refreshing = false, error = if (it.messages.isEmpty()) e.toChatError(ChatError.Load) else null)
                }
            }
        }
    }

    /** The posts list, or one post with its replies: read again at each tick; the rest (people, rights) as for a thread. */
    private fun reloadPosts(refreshing: Boolean) {
        load?.cancel()
        load = viewModelScope.launch {
            if (refreshing) _state.update { it.copy(refreshing = true) }
            var read = false
            try {
                val myId = repository.myId()
                val features = repository.features()
                if (postId != null) {
                    val post = repository.post(id, postId)
                    _state.update {
                        val known = it.messages.mapTo(HashSet()) { m -> m.id }
                        it.copy(
                            myId = myId, features = features, messages = listOf(post.post) + post.replies, postHeading = post.heading,
                            postBodyStart = post.bodyStart, loading = false, refreshing = false, error = null,
                            notice = if (it.notice == ChatError.Network) null else it.notice,
                        ).withNew(known, post.replies)
                    }
                    cut = false
                    read = true
                } else {
                    val page = repository.posts(id)
                    _state.update {
                        it.copy(
                            myId = myId, features = features, postList = mergePosts(it.postList, page.posts, page.hasMore),
                            // Only the first page is held: the server says whether more exist; with older pages read, the paging stays.
                            postsHasMore = if (it.postList.size <= page.posts.size) page.hasMore else it.postsHasMore,
                            loading = false, refreshing = false, error = null,
                            notice = if (it.notice == ChatError.Network) null else it.notice,
                        )
                    }
                    markListRead(page.posts.firstOrNull())
                }
                if (ticks++ % DIRECTORY_EVERY == 0 || refreshing || peopleStale) {
                    peopleStale = false
                    // Without the socket, this is how a conversation deleted on another device is found out.
                    if (ticks > 1) checkStillThere()
                    val directory = repository.directory(id)
                    _state.update { s -> s.copy(photos = directory.photos, presence = directory.presence, people = directory.people) }
                }
                readDeleteRights(myId)
                // « Modifier » on a row of the list opens the post with its editor, once.
                if (openEditor && postId != null) {
                    openEditor = false
                    startPostEdit()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The messages could not be read: those of the next read are new to the reader.
                if (!read) cut = true
                _state.update {
                    val nothing = if (it.postId != null) it.messages.isEmpty() else it.postList.isEmpty()
                    it.copy(loading = false, refreshing = false, error = if (nothing) e.toChatError(ChatError.Load) else null)
                }
            }
        }
    }

    private var markedHead: String? = null

    /**
     * The posts list on screen is the channel being read: read up to its newest message, once per change of the list's head.
     * Not while it is not on the front: under an open post (a push reloads it there too) or with the app away.
     */
    private suspend fun markListRead(head: ChatPostSummary?) {
        if (!following) return
        if (head == null) return markNew()
        val key = "${head.id}/${head.lastActivityAt}/${head.replyCount}"
        if (key == markedHead) return
        try {
            val newest = repository.messages(id, limit = 1).messages.lastOrNull() ?: return
            // Left meanwhile: said on the way back.
            if (!following) return
            repository.markRead(id, newest.seq)
            markedHead = key
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
        }
    }

    /** Older posts, when the list reached its bottom. */
    private fun loadOlderPosts() {
        val s = _state.value
        val last = s.postList.lastOrNull() ?: return
        if (!s.postsHasMore || s.loadingMorePosts || older?.isActive == true) return
        older = viewModelScope.launch {
            _state.update { it.copy(loadingMorePosts = true, notice = null) }
            try {
                val page = repository.posts(id, before = last.lastActivityAt)
                _state.update { it.copy(postList = appendPosts(it.postList, page.posts), postsHasMore = page.hasMore, loadingMorePosts = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loadingMorePosts = false, notice = e.toChatError(ChatError.Load)) }
            }
        }
    }

    fun onPostTitle(value: String) = _state.update { it.copy(postTitle = value.take(POST_TITLE_MAX), postProblem = null) }

    fun publishedHandled() = _state.update { it.copy(publishedPostId = null) }

    fun postDeletedHandled() = _state.update { it.copy(postDeleted = false) }

    /**
     * What decides who may delete here: the conversation (once; kind, creator, posts), the user's role, and, when a
     * webhook's message is on screen and the user is no manager, the webhooks they made. Failures leave what was known.
     */
    private suspend fun readDeleteRights(myId: String) {
        if (_state.value.direct) return
        if (_state.value.conversation == null) {
            val c = runCatching { repository.conversations() }.getOrNull()?.firstOrNull { it.id == id }
            val admin = runCatching { repository.isAdmin() }.getOrDefault(false)
            val external = runCatching { repository.isExternal() }.getOrDefault(false)
            if (c != null) _state.update { it.copy(conversation = c, isAdmin = admin, external = external) }
        }
        val s = _state.value
        if (!webhooksRead && ChatDeleteRights.needsWebhooks(s.conversation, s.botChannelId, myId, s.isAdmin, s.messages)) {
            runCatching { repository.myWebhooks(id) }.getOrNull()?.let { mine ->
                webhooksRead = true
                _state.update { it.copy(mineWebhooks = mine) }
            }
        }
    }

    /** Reads the bots and the bot channel; an older server or a failure leaves what was known. */
    private fun readBots() {
        botsRead = true
        viewModelScope.launch {
            val list = repository.bots() ?: return@launch
            val name = list.channelId?.let { id -> runCatching { repository.conversations() }.getOrNull()?.firstOrNull { it.id == id }?.name }
            _state.update { it.copy(bots = list.bots, botChannelId = list.channelId, botChannelName = name ?: it.botChannelName) }
        }
    }

    /**
     * The kind of a conversation opened from a notification (which carries its name only), and with it a direct
     * message's other person (for the bar's photo and dot).
     */
    private suspend fun resolveConversation() {
        val c = runCatching { repository.conversations() }.getOrNull()?.firstOrNull { it.id == id } ?: return
        resolved = true
        val peer = c.peer
        _state.update {
            it.copy(
                direct = !c.isTeam,
                kindResolved = true,
                peerId = peer?.id,
                // The server's name of the conversation, over the one the way in gave: that one may be old, or not its own.
                title = c.name.ifBlank { it.title },
                people = if (peer != null) it.people + (peer.id to peer) else it.people,
            )
        }
    }

    /** Older messages, when the list reached its top. */
    fun loadOlder() {
        if (postsList) return loadOlderPosts()
        val s = _state.value
        if (!s.hasMore || s.loadingMore || s.messages.isEmpty() || older?.isActive == true || !ChatScrollRules.mayLoadMore(s.focusSeq != null)) return
        older = viewModelScope.launch {
            _state.update { it.copy(loadingMore = true, notice = null) }
            try {
                val page = repository.messages(id, before = s.messages.first().seq)
                _state.update { it.copy(messages = mergeMessages(it.messages, page.messages), hasMore = page.hasMore, loadingMore = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loadingMore = false, notice = e.toChatError(ChatError.Load)) }
            }
        }
    }

    fun onDraft(value: String) {
        val before = _state.value.draft
        _state.update { it.copy(draft = value, postProblem = null, notice = if (it.notice == ChatError.DirectClosed) it.notice else null) }
        announceTyping(before, value)
    }

    // --- The socket of the open conversation ---

    /**
     * Follows the socket for this conversation until cancelled: who is typing, the messages that arrive (read at once, the
     * poll stays as the fallback), an edit or a delete (the replies at hand show the original's new state) and each
     * reconnection (nothing is replayed: the thread is read again and who was typing is forgotten). The screen calls it
     * only while it is on the front (`repeatOnLifecycle(STARTED)`): the socket then closes with the last screen that
     * needs it, and nothing is sent from the background.
     */
    suspend fun follow() {
        following = true
        try {
            kotlinx.coroutines.coroutineScope {
                // Back on the front: what came meanwhile is new to the reader.
                cut = true
                syncSoon()
                checkStillThere()
                // Back on the front: the bots (their status, their answers) may have changed meanwhile, nothing is replayed.
                if (_state.value.bots.isNotEmpty()) {
                    readBots()
                    sync()
                }
                launch { followBots() }
                live.events().collect { onLive(it) }
            }
        } finally {
            following = false
            typingThrottle.reset()
            clearTyping()
        }
    }

    /**
     * The same socket where bots exist: the bots or their commands changed (read them again; it also says so at each
     * connection), or a message of this conversation was edited (a bot's "now playing" card). Only while followed.
     */
    private suspend fun followBots() {
        _state.map { it.bots.isNotEmpty() }.distinctUntilChanged().flatMapLatest { followed ->
            if (!followed) {
                emptyFlow()
            } else {
                merge(botTicks.botTicks().map { BotEvent.Bots }, botTicks.edits().filter { it == id }.map { BotEvent.Edited })
            }
        }.collect { if (it == BotEvent.Bots) readBots() else syncSoon() }
    }

    private fun onLive(event: LiveEvent) {
        when (event) {
            LiveEvent.Reconnected -> {
                cut = true
                clearNetworkNotice()
                clearTyping()
                peopleStale = true
                syncSoon()
            }
            is LiveEvent.Typing -> noteTyping(event)
            is LiveEvent.Posted -> if (event.conversationId == id) {
                val author = event.authorId
                if (author != null && event.parentId == postId) removeTypist(author)
                if (author == null || author != _state.value.myId) syncSoon() else ownMessage(event.messageId)
            }
            is LiveEvent.Edited -> if (event.conversationId == id) syncSoon()
            is LiveEvent.Reaction -> if (event.conversationId == id) {
                parseReactions(event.reactions)?.let { setReactions(event.messageId, it) } ?: syncSoon()
            }
            is LiveEvent.Presence -> ChatStatus.of(event.status)?.let { status ->
                _state.update { s ->
                    val member = s.people[event.userId] ?: return@update s
                    s.copy(presence = s.presence + (event.userId to status), people = s.people + (event.userId to member.copy(status = event.status)))
                }
            }
            is LiveEvent.Changed -> {
                checkStillThere()
                if (event.people) {
                    peopleStale = true
                    syncSoon()
                }
            }
            is LiveEvent.Quote -> if (event.conversationId == id) {
                ChatReplies.parseQuote(event.quote)?.let { q -> _state.update { it.copy(messages = ChatReplies.applyQuote(it.messages, q)) } }
            }
        }
    }

    /** The user's own message: this phone's comes with the answer to its send, another device's is to be read. */
    private fun ownMessage(messageId: String?) {
        viewModelScope.launch {
            val settled = _state.first { !it.sending && !it.voiceSending }
            if (messageId == null || settled.messages.none { it.id == messageId }) syncSoon()
        }
    }

    private fun noteTyping(event: LiveEvent.Typing) {
        val s = _state.value
        if (event.userId == s.myId || !ChatTyping.belongsHere(event.conversationId, event.parentId, id, postId, postsList)) return
        _state.update { it.copy(typing = ChatTyping.note(it.typing, Typist(event.userId, event.name))) }
        typists.remove(event.userId)?.cancel()
        typists[event.userId] = viewModelScope.launch {
            delay(typingExpireMs)
            removeTypist(event.userId)
        }
    }

    private fun removeTypist(userId: String) {
        typists.remove(userId)?.cancel()
        _state.update { it.copy(typing = ChatTyping.remove(it.typing, userId)) }
    }

    private fun forgetTypist(list: List<Typist>, userId: String): List<Typist> {
        if (list.none { it.userId == userId }) return list
        typists.remove(userId)?.cancel()
        return ChatTyping.remove(list, userId)
    }

    private fun clearTyping() {
        typists.values.forEach { it.cancel() }
        typists.clear()
        _state.update { if (it.typing.isEmpty()) it else it.copy(typing = emptyList()) }
    }

    /** The user typed: said at most every 4 s, and only in the cases of the spec (see [ChatTyping.isTyping]). */
    private fun announceTyping(before: String, after: String) {
        if (!following) return
        val s = _state.value
        val forBot = ChatBotRules.command(after.trim(), s.bots) != null || (s.isBotChannel && s.suggestions.isNotEmpty())
        if (!ChatTyping.isTyping(before, after, editing = s.editing != null, newPost = s.postsList, forBot = forBot)) return
        typingThrottle.tryNow(clock()) { live.sendTyping(id, postId) }
    }

    // --- Replies ---

    /**
     * « Répondre »: a bar above the field names the message, and the next one goes with its id. A server that knows no
     * replies (no `replyTo` on its messages) gets the older quote at the start of the text instead.
     */
    fun startReply(messageId: String) {
        val s = _state.value
        val message = s.messages.firstOrNull { it.id == messageId } ?: return
        if (!s.canReply(message)) return
        if (!message.repliesKnown) {
            val rest = ChatReplies.splitLegacyQuote(s.draft)?.text ?: s.draft
            _state.update { it.copy(draft = ChatReplies.legacyQuoteFor(message) + rest, notice = null) }
            return
        }
        _state.update { it.copy(replyingTo = message, notice = null) }
    }

    fun cancelReply() = _state.update { it.copy(replyingTo = null) }

    /** A tap on what a reply answers: its message is brought into view, read around its `seq` when it is not on hand. */
    fun openOriginal(seq: String) {
        if (_state.value.messages.any { it.seq == seq }) return _state.update { it.copy(focusSeq = seq) }
        viewModelScope.launch {
            try {
                val page = repository.messagesAround(id, seq)
                if (page.messages.none { it.seq == seq }) return@launch _state.update { it.copy(notice = ChatError.OriginalGone) }
                val older = page.hasBefore ?: page.hasMore
                val newer = page.hasAfter == true
                _state.update {
                    val firstShown = it.messages.firstOrNull()?.order
                    it.copy(
                        // Reaching the newest messages leaves no hole: merged. Else the page replaces the thread.
                        messages = if (newer) page.messages.sortedBy { m -> m.order } else mergeMessages(it.messages, page.messages),
                        hasMore = if (newer || firstShown == null || (page.messages.firstOrNull()?.order ?: Long.MAX_VALUE) < firstShown) older else it.hasMore,
                        detached = newer,
                        focusSeq = seq,
                        notice = null,
                    )
                }
                if (!newer) markRead()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(notice = e.toChatError(ChatError.Load)) }
            }
        }
    }

    fun focusHandled() = _state.update { it.copy(focusSeq = null) }

    /** Reading down a page that is not the newest: the messages after the last one, until the newest are reached. */
    fun loadNewer() {
        val s = _state.value
        val last = s.messages.lastOrNull() ?: return
        if (!s.detached || s.loadingNewer || !ChatScrollRules.mayLoadMore(s.focusSeq != null)) return
        _state.update { it.copy(loadingNewer = true) }
        viewModelScope.launch {
            try {
                val page = repository.messagesAfter(id, last.seq)
                val more = page.hasAfter ?: (page.messages.size >= ChatRepository.PAGE)
                _state.update { it.copy(messages = mergeMessages(it.messages, page.messages), detached = more && page.messages.isNotEmpty(), loadingNewer = false) }
                if (!_state.value.detached) {
                    markRead()
                    sync()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loadingNewer = false, notice = e.toChatError(ChatError.Load)) }
            }
        }
    }

    /** Back from a page read around an old message to the newest messages. */
    fun backToLatest() {
        _state.update { it.copy(detached = false, messages = emptyList(), hasMore = false, loading = true, focusSeq = null) }
        sync()
    }

    /** The bell's choice, shown at once and sent; put back with a notice when the server refuses. */
    fun setNotifications(notifications: String) {
        val before = _state.value.own ?: return
        _state.update { it.copy(own = before.withSettings(notifications)) }
        viewModelScope.launch {
            try {
                repository.setSettings(id, notifications)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: Exception) {
                _state.update { it.copy(own = before, notice = ChatError.Settings) }
            }
        }
    }

    fun dismissNotice() = _state.update { it.copy(notice = null) }

    // --- Bots ---

    /** A line of the completion was chosen: the command and a space replace what was typed. */
    fun chooseSuggestion(suggestion: ChatBotSuggestion) = onDraft(suggestion.insertion)

    /** "Envoyer ici quand même". */
    fun sendHere() {
        _state.update { it.copy(misplaced = null) }
        send(skipBotCheck = true)
    }

    fun dismissMisplaced() = _state.update { it.copy(misplaced = null) }

    /** "Aller dans #bots": the text goes along to the channel's composer and leaves this one. */
    fun goToBotChannel() {
        val s = _state.value
        val channel = s.botChannelId
        if (channel == null || s.misplaced == null) return dismissMisplaced()
        val text = s.draft.trim()
        run {
            ChatCarriedDrafts.carry(channel, text)
            _state.update { it.copy(misplaced = null, draft = "", openBotChannel = BotChannelTarget(channel, it.botChannelName)) }
        }
    }

    fun botChannelOpened() = _state.update { it.copy(openBotChannel = null) }

    fun send() = send(skipBotCheck = false)

    private fun send(skipBotCheck: Boolean) {
        val s = _state.value
        if (!s.canSend) return
        if (s.editing != null) return saveEdit(s.editing, s.draft.trim())
        val text = s.draft.trim()
        if (s.postsList) {
            val problem = publishProblem(s.postTitle, text, s.attachments.any { it.uploaded != null })
            if (problem != null) return _state.update { it.copy(postProblem = problem) }
        }
        // A command of a bot typed anywhere but the bot channel: nobody would answer, so the user is asked first.
        if (!skipBotCheck && !s.isBotChannel && !s.inPosts) {
            val match = ChatBotRules.command(text, s.bots)
            if (match != null) {
                _state.update { it.copy(misplaced = match) }
                return
            }
        }
        val ids = s.attachments.mapNotNull { it.uploaded?.id }
        val sentKeys = s.attachments.map { it.key }.toSet()
        val reply = s.replyingTo?.takeIf { !s.inPosts }
        _state.update { it.copy(sending = true, notice = null) }
        viewModelScope.launch {
            try {
                val message = deliver(Wanted(text, ids, title = if (s.postsList) s.postTitle.trim() else null, replyTo = reply?.id))
                if (s.postsList) {
                    // The post is written: the screen opens it, and the list is read again behind it.
                    _state.update {
                        it.copy(
                            draft = if (it.draft.trim() == text) "" else it.draft,
                            postTitle = if (it.postTitle.trim() == s.postTitle.trim()) "" else it.postTitle,
                            attachments = it.attachments.filterNot { a -> a.key in sentKeys },
                            sending = false, loading = false, publishedPostId = message.id, visit = it.visit + 1,
                        )
                    }
                    sync()
                    return@launch
                }
                _state.update {
                    // Typing went on while the message left: only the text just sent is cleared.
                    it.copy(
                        messages = mergeMessages(it.messages, listOf(message)),
                        draft = if (it.draft.trim() == text) "" else it.draft,
                        attachments = it.attachments.filterNot { a -> a.key in sentKeys },
                        replyingTo = if (reply != null && it.replyingTo?.id == reply.id) null else it.replyingTo,
                        sending = false,
                        loading = false,
                    )
                }
                markRead()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = e.toChatError(ChatError.Send)
                // The message answered is gone: the answer goes as an ordinary message next time, the text is kept.
                _state.update { it.copy(sending = false, notice = error, replyingTo = if (error == ChatError.ReplyGone) null else it.replyingTo) }
            }
        }
    }

    /** What a tap sends. */
    private data class Wanted(val text: String, val ids: List<String> = emptyList(), val title: String? = null, val replyTo: String? = null)

    /** A send whose answer was lost, and what was there before it: the newest [seq], or the [posts] of a list of posts. */
    private class Doubt(val wanted: Wanted, val seq: Long, val posts: Set<String>) {
        /** The server said, after the last try, that it does not have it. */
        var absent = false
    }

    private var doubt: Doubt? = null
    private var unsureVoice: Pair<File, ChatAttachment>? = null

    /**
     * Sends [wanted], never twice. After a lost answer nobody knows whether the server took it: it is looked for at once, and
     * again before the next tap sends the same (which sends nothing while the server cannot say).
     */
    private suspend fun deliver(wanted: Wanted): ChatMessage {
        settleEarlier(wanted)
        val asked = doubt?.takeIf { it.wanted == wanted }
        if (asked != null) arrived(asked)?.let { return it.also { doubt = null } }
        val s = _state.value
        // A page of the middle of the conversation does not say what the newest message is.
        val newest = if (s.detached) repository.messages(id, limit = 1).messages else s.messages
        val sending = asked ?: Doubt(wanted, newest.maxOfOrNull { it.order } ?: 0L, s.postList.mapTo(HashSet()) { it.id })
        doubt = sending
        try {
            return repository.send(id, wanted.text, wanted.ids, wanted.title, postId, wanted.replyTo).also { doubt = null }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // Refused: nothing was stored.
            if (e is ApiException && e.status in 400..499) {
                doubt = null
                throw e
            }
            sending.absent = false
            val there = try {
                arrived(sending).also { sending.absent = it == null }
            } catch (c: CancellationException) {
                throw c
            } catch (_: Exception) {
                null
            }
            return there?.also { doubt = null } ?: throw e
        }
    }

    /**
     * Another message than the one whose answer was lost: that one is looked for first, and nothing is sent while the
     * server cannot say. There, it joins the thread, and a text corrected since waits for one more tap ([EarlierSent]).
     */
    private suspend fun settleEarlier(wanted: Wanted) {
        val earlier = doubt?.takeIf { it.wanted != wanted && !it.absent } ?: return
        val there = arrived(earlier)
        doubt = null
        if (there == null) return
        _state.update { s ->
            s.copy(
                messages = if (s.postsList) s.messages else mergeMessages(s.messages, listOf(there)),
                draft = if (s.draft.trim() == earlier.wanted.text) "" else s.draft,
                attachments = s.attachments.filterNot { it.uploaded?.id in earlier.wanted.ids },
            )
        }
        // A GIF or a voice note is no correction of a text: it goes on.
        if (earlier.wanted.text.isNotEmpty() && _state.value.draft.trim() == wanted.text && wanted.text.isNotEmpty()) throw EarlierSent()
    }

    /** The message of [doubt], when the server has it. Throws when it cannot say. */
    private suspend fun arrived(doubt: Doubt): ChatMessage? {
        val me = repository.myId()
        val wanted = doubt.wanted
        if (wanted.title != null) {
            val mine = repository.posts(id).posts.firstOrNull { it.id !in doubt.posts && it.authorId == me && it.title == wanted.title && !it.deleted }
            return mine?.let { repository.post(id, it.id).post }
        }
        val since = if (postId != null) repository.post(id, postId).replies else repository.messagesAfter(id, doubt.seq.toString()).messages
        return since.firstOrNull { m ->
            m.order > doubt.seq && m.authorId == me && !m.deleted &&
                if (wanted.ids.isEmpty()) m.attachments.isEmpty() && m.text.trim() == wanted.text else m.attachments.any { it.id in wanted.ids }
        }
    }

    // --- Editing and deleting ---

    /** Puts the text of the user's own message in the composer; sending then saves it instead of posting. */
    fun startEdit(messageId: String) {
        val s = _state.value
        val message = s.messages.firstOrNull { it.id == messageId } ?: return
        if (!s.canEditInComposer(message) || s.editing == messageId) return
        if (s.editing == null) draftBeforeEdit = s.draft
        editExpected = message.editedAt
        editOverwrite = false
        _state.update { it.copy(editing = messageId, draft = message.text, notice = null) }
    }

    /** Gives the composer back its draft. */
    fun cancelEdit() {
        if (_state.value.editing == null) return
        _state.update { it.copy(editing = null, draft = draftBeforeEdit, notice = null) }
        draftBeforeEdit = ""
    }

    private fun saveEdit(messageId: String, text: String) {
        _state.update { it.copy(sending = true, notice = null) }
        viewModelScope.launch {
            try {
                val saved = repository.edit(id, messageId, text, check = !editOverwrite, expected = editExpected)
                _state.update {
                    it.copy(messages = mergeMessages(it.messages, listOf(saved)), editing = null, draft = draftBeforeEdit, sending = false)
                }
                draftBeforeEdit = ""
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = e.toChatError(ChatError.Edit)
                _state.update {
                    // Deleted meanwhile: nothing left to edit, the composer goes back to its draft.
                    if (error == ChatError.MessageDeleted || error == ChatError.NotAuthor || error == ChatError.Gone) {
                        it.copy(editing = null, draft = draftBeforeEdit, sending = false, notice = error)
                    } else if (error == ChatError.EditConflict) {
                        // Changed meanwhile: the typed text stays in the composer, the thread shows the new version
                        // (read again below), and the next save replaces it, as the notice says.
                        editOverwrite = true
                        it.copy(sending = false, notice = error)
                    } else {
                        it.copy(sending = false, notice = error)
                    }
                }
            }
        }
    }

    // --- The open post's editor ---

    /** Opens the editor of the open post (title and text), when the contract's rule lets the user. */
    fun startPostEdit() {
        val s = _state.value
        val post = s.post ?: return
        if (s.postEdit != null || !s.canEdit(post)) return
        // The title is offered only when the server gives it back (an older one ignores or refuses it).
        _state.update {
            it.copy(postEdit = PostEdit(title = post.title.orEmpty(), text = post.text, titleEditable = post.title != null, openedEditedAt = post.editedAt), notice = null)
        }
    }

    fun onPostEditTitle(value: String) = _state.update { s -> s.postEdit?.let { s.copy(postEdit = it.copy(title = value, problem = null)) } ?: s }

    fun onPostEditText(value: String) = _state.update { s -> s.postEdit?.let { s.copy(postEdit = it.copy(text = value, problem = null)) } ?: s }

    /** Closes the editor and drops what was typed. */
    fun cancelPostEdit() = _state.update { it.copy(postEdit = null) }

    /** Back or « Annuler »: at once when nothing changed, else the question first (a tap outside does nothing). */
    fun askCancelPostEdit() = _state.update { s ->
        val edit = s.postEdit ?: return@update s
        when {
            edit.saving -> s
            edit.changed -> s.copy(postEdit = edit.copy(confirmDiscard = true))
            else -> s.copy(postEdit = null)
        }
    }

    /** « Continuer » : back to the typed text. */
    fun keepPostEdit() = _state.update { s -> s.postEdit?.let { s.copy(postEdit = it.copy(confirmDiscard = false)) } ?: s }

    /** Saves the open post. Nothing typed is lost on a failure: the editor stays with its text and says why. */
    fun savePostEdit() {
        val s = _state.value
        val edit = s.postEdit ?: return
        val post = s.post ?: return
        if (edit.saving) return
        val problem = editProblem(edit.title, edit.titleEditable, edit.text, post.attachments.isNotEmpty() || post.card != null)
        if (problem != null) {
            _state.update { it.copy(postEdit = edit.copy(problem = problem)) }
            return
        }
        val title = edit.title.trim().takeIf { edit.titleEditable && it != post.title }
        val text = edit.text.trim()
        if (title == null && text == post.text.trim()) {
            _state.update { it.copy(postEdit = null) }
            return
        }
        _state.update { it.copy(postEdit = edit.copy(saving = true, problem = null, error = null, newer = null)) }
        viewModelScope.launch {
            try {
                val saved = repository.edit(id, post.id, text, title = title, check = true, expected = edit.openedEditedAt)
                _state.update { it.copy(messages = mergeMessages(it.messages, listOf(saved)), postEdit = null) }
                // The heading, the body start and the list follow the change.
                sync()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = e.toChatError(ChatError.Edit)
                if (error == ChatError.EditConflict) {
                    val newer = runCatching { repository.post(id, post.id).post }.getOrNull()
                    _state.update { s -> s.postEdit?.let { s.copy(postEdit = it.copy(saving = false, error = error, newer = newer)) } ?: s }
                } else if (error == ChatError.MessageDeleted || error == ChatError.Gone) {
                    _state.update { it.copy(postEdit = null, notice = error) }
                    sync()
                } else {
                    _state.update { s -> s.postEdit?.let { s.copy(postEdit = it.copy(saving = false, error = error)) } ?: s }
                }
            }
        }
    }

    /** After a conflict: leaves what was typed and shows the post as it is now. */
    fun useNewerPost() {
        val newer = _state.value.postEdit?.newer ?: return
        _state.update { it.copy(postEdit = PostEdit(newer.title.orEmpty(), newer.text, newer.title != null, newer.editedAt), messages = mergeMessages(it.messages, listOf(newer))) }
    }

    /** After a conflict: keeps what was typed and saves it over the newer version. */
    fun overwriteNewerPost() {
        val edit = _state.value.postEdit ?: return
        val newer = edit.newer ?: return
        _state.update { it.copy(postEdit = edit.copy(openedEditedAt = newer.editedAt, newer = null, error = null)) }
        savePostEdit()
    }

    /**
     * Deletes a message the user may delete (their own, or, for a manager or the maker of a webhook, the rules of
     * [ChatDeleteRights]). Afterwards the thread is read again: a post goes with its replies. A message someone else
     * deleted first is no error.
     */
    fun deleteMessage(messageId: String) {
        val message = _state.value.messages.firstOrNull { it.id == messageId } ?: return
        if (_state.value.deletePrompt(message) == null) return
        runDelete(messageId)
    }

    /** The delete tool of a row of the posts list: the same rules, the list read again after. */
    fun deletePost(postId: String) {
        val s = _state.value
        val row = s.postList.firstOrNull { it.id == postId } ?: return
        if (s.deletePromptFor(row) == null) return
        runDelete(postId)
    }

    private fun runDelete(messageId: String) {
        viewModelScope.launch {
            try {
                val deleted = repository.delete(id, messageId)
                _state.update {
                    it.copy(
                        messages = if (it.postsList) it.messages else mergeMessages(it.messages, listOf(deleted)),
                        editing = if (it.editing == messageId) null else it.editing,
                        draft = if (it.editing == messageId) draftBeforeEdit else it.draft,
                        postDeleted = it.postId == messageId,
                    )
                }
                sync()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = e.toChatError(ChatError.Delete)
                if (error == ChatError.MessageDeleted) {
                    // Already deleted by someone else: the screen just shows it so.
                    _state.update { it.copy(editing = if (it.editing == messageId) null else it.editing, draft = if (it.editing == messageId) draftBeforeEdit else it.draft) }
                    sync()
                } else {
                    _state.update { it.copy(notice = error) }
                }
            }
        }
    }

    /** The author takes a link card off their message; the answer is the message as everyone now sees it. */
    fun removePreview(messageId: String, previewId: String) {
        val s = _state.value
        val message = s.messages.firstOrNull { it.id == messageId } ?: return
        if (!ChatLinkPreviewRules.canRemove(message, s.myId)) return
        viewModelScope.launch {
            try {
                val changed = repository.removePreview(id, messageId, previewId)
                _state.update { it.copy(messages = mergeMessages(it.messages, listOf(changed))) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(notice = e.toChatError(ChatError.PreviewRemove)) }
            }
        }
    }

    // --- Files ---

    /** Files from the Photo Picker or the document picker: each is described, checked against the limits, and uploaded. */
    fun addFiles(uris: List<String>) {
        viewModelScope.launch {
            for (uri in uris) {
                if (_state.value.attachments.size >= ChatThreadUiState.ATTACHMENTS_MAX) {
                    _state.update { it.copy(notice = ChatError.TooMany) }
                    break
                }
                val picked = try {
                    files.describe(uri)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    _state.update { it.copy(notice = ChatError.Attach) }
                    continue
                }
                if (picked.size > _state.value.features.maxAttachmentBytes) {
                    _state.update { it.copy(notice = ChatError.TooLarge) }
                    continue
                }
                val key = nextKey++
                _state.update {
                    it.copy(
                        attachments = it.attachments + PendingAttachment(key, uri, picked.name, picked.mime, picked.size),
                        notice = null,
                    )
                }
                uploads[key] = launch { upload(key, picked) }
            }
        }
    }

    private suspend fun upload(key: Long, picked: PickedFile) {
        try {
            val body = picked.uploadBody { p -> setAttachment(key) { it.copy(progress = p) } }
            val attachment = repository.upload(id, picked.name, body)
            setAttachment(key) { it.copy(uploaded = attachment, progress = 1f) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            // One update: the failed flag and its notice appear together (two updates let a reader see the flag without the notice).
            val notice = e.toChatError(ChatError.Attach)
            _state.update { s -> s.copy(attachments = s.attachments.map { if (it.key == key) it.copy(failed = true) else it }, notice = notice) }
        } finally {
            uploads.remove(key)
        }
    }

    private fun setAttachment(key: Long, change: (PendingAttachment) -> PendingAttachment) =
        _state.update { s -> s.copy(attachments = s.attachments.map { if (it.key == key) change(it) else it }) }

    /** Takes a file off the next message: stops its upload, and deletes it from the server once it was there. */
    fun removeAttachment(key: Long) {
        val removed = _state.value.attachments.firstOrNull { it.key == key } ?: return
        uploads.remove(key)?.cancel()
        _state.update { s -> s.copy(attachments = s.attachments.filterNot { it.key == key }, notice = null) }
        removed.uploaded?.let { uploaded ->
            viewModelScope.launch { runCatching { repository.deleteAttachment(id, uploaded.id) } }
        }
    }

    /** A tap on a file of the thread: downloaded to the cache, then [toOpen] says the app can open it. */
    fun open(attachment: ChatAttachment) {
        if (_state.value.opening != null) return
        _state.update { it.copy(opening = attachment.id, notice = null) }
        viewModelScope.launch {
            try {
                val file = media.file(attachment.url, attachment.filename)
                _state.update { it.copy(opening = null, toOpen = DownloadedFile(file, attachment.contentType, attachment.filename)) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(opening = null, notice = e.toChatError(ChatError.Open)) }
            }
        }
    }

    fun openHandled(failed: Boolean = false) = _state.update { it.copy(toOpen = null, notice = if (failed) ChatError.Open else it.notice) }

    // --- Voice notes ---

    /** The microphone button, once RECORD_AUDIO is granted: a note of the thread stops playing, the take begins. */
    fun startRecording() {
        playback.stop()
        _state.update { it.copy(notice = null) }
        recorder.start()
    }

    /** The stop button: the take is kept to listen to, send or delete. */
    fun stopRecording() = recorder.stop()

    /** The cross: the take is dropped, its file deleted. */
    fun cancelRecording() {
        if (_state.value.voiceSending) return
        if (playback.state.value.key == PlaybackState.DRAFT) playback.stop()
        recorder.cancel()
    }

    fun recordingPermissionRefused(blocked: Boolean) = recorder.permissionRefused(blocked)

    fun dismissRecorderProblem() = recorder.dismissProblem()

    /** Uploads the take as a voice note (with its length and waveform) and sends it as a message of its own; the draft stays. */
    fun sendVoice() {
        val take = _state.value.recorder as? RecorderState.Recorded ?: return
        if (_state.value.voiceSending) return
        if (playback.state.value.key == PlaybackState.DRAFT) playback.stop()
        _state.update { it.copy(voiceSending = true, notice = null) }
        viewModelScope.launch {
            var uploaded: ChatAttachment? = null
            try {
                val body = UploadBody("audio/mp4".toMediaTypeOrNull(), take.file.length(), { take.file.inputStream() })
                // One sent before whose answer was lost: the same file, which the server takes in one message only.
                uploaded = unsureVoice?.takeIf { it.first == take.file }?.second ?: repository.uploadVoice(id, VOICE_FILENAME, body, take.durationMs, take.waveform)
                val reply = _state.value.replyingTo?.takeIf { !_state.value.inPosts }
                val message = deliver(Wanted("", listOf(uploaded.id), replyTo = reply?.id))
                recorder.cancel()
                _state.update {
                    it.copy(
                        messages = mergeMessages(it.messages, listOf(message)), voiceSending = false, loading = false,
                        replyingTo = if (reply != null && it.replyingTo?.id == reply.id) null else it.replyingTo,
                    )
                }
                markRead()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // The take stays, to send again; a file the server holds but no message uses is given back.
                val unsure = uploaded?.takeIf { u -> doubt?.let { it.wanted.ids == listOf(u.id) && !it.absent } == true }
                unsureVoice = unsure?.let { take.file to it }
                if (unsure == null) uploaded?.let { u -> runCatching { repository.deleteAttachment(id, u.id) } }
                val error = e.toChatError(ChatError.VoiceSend)
                _state.update { it.copy(voiceSending = false, notice = error) }
            }
        }
    }

    /** Play or pause a note of the thread; another one playing stops. */
    fun toggleVoice(attachment: ChatAttachment) = playback.toggle(attachment.id) { voiceFile(attachment) }

    /** A tap or a drag on the waveform: [fraction] of the note's length. */
    fun seekVoice(attachment: ChatAttachment, fraction: Float) {
        val total = attachment.voice?.durationMs ?: return
        playback.seek(attachment.id, (total * fraction.coerceIn(0f, 1f)).toLong()) { voiceFile(attachment) }
    }

    /** Listens to the take before sending it. */
    fun toggleDraftVoice() {
        val take = _state.value.recorder as? RecorderState.Recorded ?: return
        playback.toggle(PlaybackState.DRAFT) { take.file }
    }

    fun seekDraftVoice(fraction: Float) {
        val take = _state.value.recorder as? RecorderState.Recorded ?: return
        playback.seek(PlaybackState.DRAFT, (take.durationMs * fraction.coerceIn(0f, 1f)).toLong()) { take.file }
    }

    fun cycleVoiceSpeed() = playback.cycleSpeed()

    private suspend fun voiceFile(attachment: ChatAttachment): File = media.file(attachment.url, "voice-${attachment.id}.m4a")

    /** « Résumer »: the summary is made once for everyone; the transcript the server answers replaces the one shown. */
    fun summarize(messageId: String, attachmentId: String) {
        if (_state.value.summaries[attachmentId]?.loading == true) return
        _state.update { it.copy(summaries = it.summaries + (attachmentId to SummaryProgress(loading = true))) }
        viewModelScope.launch {
            try {
                val answer = repository.summarizeVoice(id, attachmentId)
                _state.update { s ->
                    val current = s.messages.firstOrNull { it.id == messageId }?.attachments?.firstOrNull { it.id == attachmentId }?.voice?.transcript
                    val transcript = (answer.transcript ?: current)?.let { t ->
                        if (t.summary.isNullOrBlank()) t.copy(summary = answer.summary) else t
                    }
                    s.copy(
                        // A note that has no transcript here has nowhere to show a summary.
                        messages = if (transcript == null) s.messages else s.messages.map { if (it.id == messageId) it.withTranscript(attachmentId, transcript) else it },
                        summaries = s.summaries - attachmentId,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(summaries = it.summaries + (attachmentId to SummaryProgress(error = e.toChatError(ChatError.Summary)))) }
            }
        }
    }

    /** The screen leaves the front: the sound stops, and a take under way is kept to be listened to (the microphone is not given to an app in the background). */
    fun leaveScreen() {
        playback.stop()
        if (_state.value.recorder is RecorderState.Recording) recorder.stop()
    }

    override fun onCleared() {
        playback.stop()
        recorder.cancel()
    }

    // --- Reactions ---

    /** Puts the user's [emoji] on a message, or takes it off when it is there: shown at once, then what the server says. */
    fun toggleReaction(messageId: String, emoji: String) {
        val message = _state.value.messages.firstOrNull { it.id == messageId } ?: return
        val on = message.reactions.firstOrNull { it.emoji == emoji }?.me != true
        val r = reacting[messageId]?.takeIf { it.job?.isActive == true } ?: Reacting(message.reactions).also { reacting[messageId] = it }
        setReactions(messageId, applyReaction(message.reactions, emoji, on))
        val tap = ++r.taps
        val previous = r.job
        // In the order of the taps, so that the server ends with the last one; an answer to an earlier tap shows nothing.
        r.job = viewModelScope.launch {
            previous?.join()
            val refused = try {
                r.known = repository.react(id, messageId, emoji, on)
                null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                e
            }
            if (r.taps == tap) setReactions(messageId, r.known)
            if (refused != null) _state.update { it.copy(notice = refused.toChatError(ChatError.React)) }
        }
    }

    /** The taps on a message's reactions still on their way: what the server last said of them, and the last request. */
    private class Reacting(var known: List<ChatReaction>) {
        var taps = 0
        var job: Job? = null
    }

    private fun setReactions(messageId: String, reactions: List<ChatReaction>) =
        _state.update { s -> s.copy(messages = s.messages.map { if (it.id == messageId) it.copy(reactions = reactions) else it }) }

    // --- GIFs ---

    fun openGifs() {
        if (!_state.value.features.gifs) return
        _state.update { it.copy(gif = GifUiState()) }
        searchGifs("")
    }

    fun closeGifs() {
        gifLoad?.cancel()
        _state.update { it.copy(gif = null) }
    }

    /** A new search (an empty one is the trending GIFs). */
    fun searchGifs(query: String) {
        gifLoad?.cancel()
        _state.update { it.copy(gif = (it.gif ?: GifUiState()).copy(query = query, gifs = emptyList(), loading = true, nextOffset = null, error = null)) }
        gifLoad = viewModelScope.launch { readGifs(query, 0) }
    }

    fun moreGifs() {
        val g = _state.value.gif ?: return
        val offset = g.nextOffset ?: return
        if (g.loading || gifLoad?.isActive == true) return
        _state.update { it.copy(gif = g.copy(loading = true)) }
        gifLoad = viewModelScope.launch { readGifs(g.query, offset) }
    }

    private suspend fun readGifs(query: String, offset: Int) {
        try {
            val page = repository.gifs(query, offset)
            _state.update { s ->
                val g = s.gif ?: return@update s
                if (g.query != query) return@update s
                s.copy(gif = g.copy(gifs = g.gifs + page.gifs, nextOffset = page.nextOffset, loading = false, error = null))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { s -> s.copy(gif = s.gif?.copy(loading = false, error = e.toChatError(ChatError.Gifs))) }
        }
    }

    /** A picked GIF goes as a message whose text is its link; the server shows it animated. */
    fun sendGif(gif: ChatGif) {
        if (_state.value.sending) return
        _state.update { it.copy(gif = null, sending = true, notice = null) }
        viewModelScope.launch {
            try {
                val reply = _state.value.replyingTo?.takeIf { !_state.value.inPosts }
                val message = deliver(Wanted(gif.url, replyTo = reply?.id))
                _state.update {
                    it.copy(
                        messages = mergeMessages(it.messages, listOf(message)), sending = false, loading = false,
                        replyingTo = if (reply != null && it.replyingTo?.id == reply.id) null else it.replyingTo,
                    )
                }
                markRead()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                val error = e.toChatError(ChatError.Send)
                _state.update { it.copy(sending = false, notice = error, replyingTo = if (error == ChatError.ReplyGone) null else it.replyingTo) }
            }
        }
    }

    private var markedNew = false

    /**
     * A channel not opened yet (`isNew`) that has no message is marked "0", once: nothing else would tell the server. One
     * with messages is marked by the usual path, up to the newest. Only once read, and on the front.
     */
    private suspend fun markNew() {
        val s = _state.value
        if (markedNew || !following || s.own?.isNew != true) return
        if (postId != null || s.loading || s.error != null) return
        if (if (postsList) s.postList.isNotEmpty() else s.messages.isNotEmpty()) return
        markedNew = true
        // Not arrived: the next read says it again.
        if (!sayRead("0")) markedNew = false
    }

    /**
     * The mark on its way is not cancelled with the read that asked for it (another one replaces it at once): cancelled
     * after it left, it would be said twice. False when it did not arrive.
     */
    private suspend fun sayRead(seq: String): Boolean = withContext(NonCancellable) {
        runCatching { repository.markRead(id, seq) }.isSuccess
    }

    /** Moves the read mark to the newest message shown, while the screen is on the front; a failure is silent (the next tick tries again). */
    private suspend fun markRead() {
        // A post's replies are not the whole channel: only the posts list (and a thread) mark it read.
        if (postId != null || postsList || _state.value.detached) return
        // A read under way when the app leaves shows nobody anything: [follow] reads again on the way back, and it is said then.
        if (!following) return
        val last = _state.value.messages.lastOrNull() ?: return markNew()
        if (last.order <= markedSeq) return
        val before = markedSeq
        markedSeq = last.order
        if (!sayRead(last.seq) && markedSeq == last.order) markedSeq = before
    }

    internal companion object {
        const val POLL_MS = 6_000L
        const val VOICE_FILENAME = "note-vocale.m4a"
        const val DIRECTORY_EVERY = 5
    }
}
