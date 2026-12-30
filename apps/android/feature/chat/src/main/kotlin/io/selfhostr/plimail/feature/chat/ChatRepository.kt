package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.NotificationPlaces
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import okhttp3.RequestBody
import javax.inject.Inject
import javax.inject.Singleton

/** What the members of a conversation show: their status and photo path where they have one, and the members themselves, by user id. */
internal class ChatDirectory(
    val presence: Map<String, ChatStatus> = emptyMap(),
    val photos: Map<String, String> = emptyMap(),
    val people: Map<String, ChatMember> = emptyMap(),
) {
    companion object {
        fun of(members: List<ChatMember>) = ChatDirectory(
            presence = members.mapNotNull { m -> m.presence?.let { m.id to it } }.toMap(),
            photos = members.mapNotNull { m -> m.photoUrl?.let { m.id to it } }.toMap(),
            people = members.associateBy { it.id },
        )
    }
}

/** What `chat.me` says: no [org] means the user is in none, and the chat has nothing to show. */
internal class ChatSeat(
    val org: ChatOrg?,
    val userId: String,
    val role: String? = null,
    val features: ChatFeatures = ChatFeatures(),
    val unreadTotal: Int = 0,
    val createChannels: Boolean = true,
) {
    val isAdmin: Boolean get() = role == "admin"
}

/**
 * The chat routes behind plain calls. A failure is an `ApiException` (an answer) or an `IOException` (the
 * network): [toChatError] tells the screens apart.
 */
@Singleton
internal class ChatRepository @Inject constructor(private val api: ChatApi, private val recents: RecentChats = RecentChats()) {
    /** The caller's place, forgotten with the account ([RecentChats.clear]). */
    private val seat: ChatSeat? get() = recents.known.seat

    /** Changes when the account does. */
    val turn: Int get() = recents.turn

    suspend fun me(): ChatSeat {
        val asked = recents.turn
        val me = api.me().bodyOrThrow()
        return ChatSeat(me.org, me.userId, me.role, me.features, me.unreadTotal, me.createChannels && me.features.createChannels).also {
            recents.read(asked, seat = it)
        }
    }

    /** The caller's own id (to tell their messages), read once. */
    suspend fun myId(): String = (seat ?: me()).userId

    /** What the server offers (GIFs, the largest file), read once. */
    suspend fun features(): ChatFeatures = (seat ?: me()).features

    suspend fun conversations(): List<ChatConversation> {
        val asked = recents.turn
        val order = recents.ask()
        return api.conversations().bodyOrThrow().conversations.also { recents.read(asked, conversations = it, order = order) }
    }

    /** The conversations deleted or left, here or on another device, by id ([RecentChats.gone]). */
    val gone get() = recents.gone

    /** The bots and the bot channel; null on an older server (no such route) and on any failure. */
    internal suspend fun bots(): ChatBotList? = softly { api.bots().bodyOrThrow() }

    suspend fun members(): List<ChatMember> {
        val asked = recents.turn
        return api.members().bodyOrThrow().members.also { recents.read(asked, members = it) }
    }

    /** What this account's chat held when it was last read, without the network. */
    fun known(): RecentChats.Known = recents.known

    /** The members, or null when they cannot be read (the list then keeps the ones it had). */
    suspend fun membersOrNull(): List<ChatMember>? = softly { members() }

    suspend fun openDirect(userId: String): ChatConversation = api.openDirect(OpenDirectBody(userId)).bodyOrThrow().conversation

    /** The [limit] messages just before [before] (the newest when null), oldest first. */
    suspend fun messages(conversationId: String, before: String? = null, limit: Int = PAGE): MessagesPage =
        api.messages(conversationId, before, limit).bodyOrThrow()

    /**
     * Written to the network once at most: OkHttp would send it again by itself when a kept connection drops before the
     * answer, even one the server already took. A lost answer comes back as an error, never as a second message.
     */
    suspend fun send(
        conversationId: String,
        text: String,
        attachmentIds: List<String> = emptyList(),
        title: String? = null,
        parentId: String? = null,
        replyTo: String? = null,
    ): ChatMessage {
        val json = PlimailHttp.requestJson.encodeToString(SendBody.serializer(), SendBody(text, attachmentIds.takeIf { it.isNotEmpty() }, title, parentId, replyTo))
        return api.send(conversationId, OneShotBody(json.encodeToByteArray())).bodyOrThrow().message
    }

    /** The page centred on [seq] (how a reply opens its original), with whether older and newer messages exist. */
    suspend fun messagesAround(conversationId: String, seq: String, limit: Int = PAGE): MessagesPage =
        api.messages(conversationId, limit = limit, around = seq).bodyOrThrow()

    /** The [limit] messages just after [seq], oldest first (scrolling down from a page that is not the newest). */
    suspend fun messagesAfter(conversationId: String, seq: String, limit: Int = PAGE): MessagesPage =
        api.messages(conversationId, limit = limit, after = seq).bodyOrThrow()

    suspend fun posts(conversationId: String, before: String? = null): PostsPage = api.posts(conversationId, before, POSTS_PAGE).bodyOrThrow()

    suspend fun post(conversationId: String, postId: String): PostResponse = api.post(conversationId, postId).bodyOrThrow()

    suspend fun createTeam(name: String, memberIds: List<String>): ChatTeam =
        api.createTeam(CreateTeamBody(name, memberIds)).bodyOrThrow().team

    /** Renames the team and/or replaces its members; what is null stays. The creator or an organisation admin only. */
    suspend fun updateTeam(id: String, name: String? = null, memberIds: List<String>? = null): ChatTeam =
        api.updateTeam(id, UpdateTeamBody(name, memberIds)).bodyOrThrow().team

    suspend fun deleteTeam(id: String) = end(id) { api.deleteTeam(id).bodyOrThrow() }

    suspend fun leaveTeam(id: String) = end(id) { api.leaveTeam(id).bodyOrThrow() }

    /** For the caller only: the other person keeps theirs. */
    suspend fun deleteDirect(id: String) = end(id) { api.deleteDirect(id).bodyOrThrow() }

    /** [call] takes the conversation away; one that is not there any more (`chat_not_found`) is taken away already. */
    private suspend fun end(id: String, call: suspend () -> Unit) {
        try {
            call()
        } catch (e: ApiException) {
            if (!e.isChatGone()) throw e
        }
        recents.forget(id)
    }

    /** Counted in [settingsPending], so that a list read before does not take the count away again. */
    suspend fun markUnread(id: String) {
        settingsPending.incrementAndGet()
        try {
            api.markUnread(id).bodyOrThrow()
        } finally {
            settingsPending.decrementAndGet()
        }
    }

    /** The members of one conversation, with what each shows (photo, status, job title). */
    suspend fun conversationMembers(id: String): List<ChatMember> = api.conversationMembers(id).bodyOrThrow().members

    /**
     * Saves a message's new text (and a post's new [title], left out when unchanged). [expected] is the `editedAt` the
     * editor opened (null: never edited): the server refuses with `chat_edit_conflict` when it changed since. Left
     * out (the [check] flag off) there is no check.
     */
    suspend fun edit(conversationId: String, messageId: String, text: String, title: String? = null, check: Boolean = false, expected: String? = null): ChatMessage =
        api.editMessage(conversationId, messageId, editBody(text, title, check, expected)).bodyOrThrow().message

    /** The ids of the webhooks of the team the user made. */
    suspend fun myWebhooks(conversationId: String): Set<String> =
        api.webhooks(conversationId).bodyOrThrow().webhooks.filter { it.mine }.map { it.id }.toSet()

    /** Whether the user is an organisation admin (from `chat.me`, read once). */
    suspend fun isAdmin(): Boolean = (seat ?: me()).isAdmin

    /** An external user (`createChannels: false`): they edit only their own posts. */
    suspend fun isExternal(): Boolean = !(seat ?: me()).createChannels

    suspend fun delete(conversationId: String, messageId: String): ChatMessage =
        api.deleteMessage(conversationId, messageId).bodyOrThrow().message

    suspend fun removePreview(conversationId: String, messageId: String, previewId: String): ChatMessage =
        api.removePreview(conversationId, messageId, previewId).bodyOrThrow().message

    /** Uploads [body] as one file of the conversation, not yet sent with a message. */
    suspend fun upload(conversationId: String, filename: String, body: RequestBody): ChatAttachment =
        api.uploadAttachment(conversationId, headerName(filename), body).bodyOrThrow().attachment

    /** Uploads a recorded note: [durationMs] and the [waveform] (see [waveformHeader]) mark the file as a voice note. */
    suspend fun uploadVoice(conversationId: String, filename: String, body: RequestBody, durationMs: Long, waveform: List<Int>): ChatAttachment =
        api.uploadAttachment(conversationId, headerName(filename), body, durationMs, waveformHeader(waveform)).bodyOrThrow().attachment

    /** The summary of a note's transcription, with the transcript as the server now holds it. */
    suspend fun summarizeVoice(conversationId: String, attachmentId: String): VoiceSummaryResponse =
        api.summarizeVoice(conversationId, attachmentId).bodyOrThrow()

    suspend fun deleteAttachment(conversationId: String, attachmentId: String) {
        api.deleteAttachment(conversationId, attachmentId).bodyOrThrow()
    }

    /** The reactions of the message once the user's [emoji] is on ([on]) or off it. */
    suspend fun react(conversationId: String, messageId: String, emoji: String, on: Boolean): List<ChatReaction> =
        (if (on) api.addReaction(conversationId, messageId, emoji) else api.removeReaction(conversationId, messageId, emoji))
            .bodyOrThrow().reactions

    suspend fun gifs(query: String, offset: Int): GifsPage =
        api.gifs(query.trim().ifEmpty { null }, offset.takeIf { it > 0 }, GIF_PAGE).bodyOrThrow()

    /**
     * What the members of [conversationId] show, in one read of `chat.conversationMembers`; a server or a conversation
     * that has none gives nothing, never an error.
     */
    suspend fun directory(conversationId: String): ChatDirectory =
        softly { ChatDirectory.of(conversationMembers(conversationId)) } ?: ChatDirectory()

    /** [block]'s result, or null when it failed for a reason other than being cancelled. */
    private suspend fun <T> softly(block: suspend () -> T): T? = try {
        block()
    } catch (e: kotlin.coroutines.cancellation.CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    suspend fun presenceSettings(): ChatPresenceSettings = api.presenceSettings().bodyOrThrow()

    /** The same, or null from a server that has no presence. */
    suspend fun presenceSettingsOrNull(): ChatPresenceSettings? = softly { presenceSettings() }

    /** Sets the chosen [status] (null: automatic) and/or [calendarDnd]; what is not given stays. */
    suspend fun updatePresence(status: ChatStatus?, setStatus: Boolean, calendarDnd: Boolean?): ChatPresenceSettings {
        val body = buildJsonObject {
            if (setStatus) put("status", status?.let { JsonPrimitive(it.wire) } ?: JsonNull)
            if (calendarDnd != null) put("calendarDnd", JsonPrimitive(calendarDnd))
        }
        return api.updatePresenceSettings(body).bodyOrThrow()
    }

    /** The caller's own profile (photo, custom status, job title); null from a server without profiles. */
    suspend fun myProfile(userId: String): ChatProfile? =
        softly { api.profiles().bodyOrThrow().profiles.firstOrNull { it.userId == userId } }

    suspend fun uploadPhoto(body: RequestBody): ChatProfile = api.uploadPhoto(body).bodyOrThrow().profile

    suspend fun deletePhoto() {
        api.deletePhoto().bodyOrThrow()
    }

    /** Sets what is given (the others stay); the server answers the choices as now stored. */
    suspend fun setSettings(id: String, notifications: String? = null, hidden: Boolean? = null) {
        val body = buildJsonObject {
            notifications?.let { put("notifications", JsonPrimitive(it)) }
            hidden?.let { put("hidden", JsonPrimitive(it)) }
        }
        // One after the other in the order of the taps; only the keys given are sent, so none undoes another's.
        settingsPending.incrementAndGet()
        try {
            settingsWrites.withLock { api.setSettings(id, body).bodyOrThrow() }
        } finally {
            settingsPending.decrementAndGet()
        }
    }

    private val settingsWrites = kotlinx.coroutines.sync.Mutex()

    /** The choices asked for and not written yet: while there are some, what is on screen is newer than any list read. */
    val settingsPending = java.util.concurrent.atomic.AtomicInteger()

    /** What the list takes of the preferences; null for what cannot be read (the list then keeps what it had). */
    internal class ListPreferences(val order: ChatOrder?, val usual: String?)

    /** The user's own order of the teams and rooms, and [usualNotifications], in one read of the preferences. */
    suspend fun listPreferences(): ListPreferences {
        val preferences = softly { api.preferences().bodyOrThrow() } ?: return ListPreferences(null, null)
        return ListPreferences(softly { ChatOrder.of(preferences["chatOrder"]) }, softly { usualOf(preferences) })
    }

    /**
     * The default of the whole chat (`chatNotifications`), or null when the server may not have it: an older one answers
     * 200 to the key and drops it, so it counts only when the preferences hold it, or when the accounts say their places
     * (both came with migration 0101).
     */
    suspend fun usualNotifications(): String? = softly { usualOf(api.preferences().bodyOrThrow()) }

    private suspend fun usualOf(preferences: JsonObject): String? {
        val own = NotificationPlaces.known((preferences["chatNotifications"] as? JsonPrimitive)?.takeIf { it.isString }?.content)
        return own ?: if (api.accountsRaw().bodyOrThrow().any { (it as? JsonObject)?.get("notifications") is JsonPrimitive }) NotificationPlaces.ALL else null
    }

    suspend fun markRead(conversationId: String, seq: String) {
        api.markRead(conversationId, ReadBody(seq)).bodyOrThrow()
    }

    /** Read up to its last message; counted in [settingsPending], so that a list read before does not bring the count back. */
    suspend fun markReadFromList(conversation: ChatConversation) {
        settingsPending.incrementAndGet()
        try {
            // A new channel without a message is opened with "0" (specs/api/chat.md#chatmarkread).
            markRead(conversation.id, conversation.lastMessage?.seq ?: "0")
        } finally {
            settingsPending.decrementAndGet()
        }
    }

    companion object {
        const val PAGE = 50
        const val POSTS_PAGE = 30
        const val GIF_PAGE = 24

        /** `X-Filename`: `encodeURIComponent` of the name, at most 200 characters, the extension kept. */
        fun headerName(filename: String): String {
            val clean = filename.filterNot { it.isISOControl() || it == '/' || it == '\\' }.ifBlank { "fichier" }
            val short = if (clean.length <= 200) clean else {
                val ext = clean.substringAfterLast('.', "").takeIf { it.length in 1..12 }?.let { ".$it" }.orEmpty()
                clean.take(200 - ext.length) + ext
            }
            return java.net.URLEncoder.encode(short, "UTF-8").replace("+", "%20")
        }
    }
}
