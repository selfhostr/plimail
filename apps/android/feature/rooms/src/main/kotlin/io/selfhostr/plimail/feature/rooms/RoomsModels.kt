package io.selfhostr.plimail.feature.rooms

import kotlinx.serialization.Serializable

// The shapes of specs/api/chat-rooms.md (packages/contract/src/api/chat-rooms.ts), as the phone reads them. Written by
// hand: the generated client takes only the contract tags of `apiTags`, and chat is not one of them.

/** Who gets in: `org` (everyone), `members` (the others see a lock), `hidden` (nobody else knows it exists). */
enum class RoomAccess(val wire: String) {
    Org("org"),
    Members("members"),
    Hidden("hidden"),
    ;

    companion object {
        /** An access this app does not know reads as the strictest it does. */
        fun of(wire: String?): RoomAccess = entries.firstOrNull { it.wire == wire } ?: Members
    }
}

/** Someone in a room now. [kind] is `member` or `bot`; [userId] is null for a bot. */
@Serializable
data class ChatRoomParticipant(
    val identity: String,
    val kind: String = "member",
    val userId: String? = null,
    val name: String = "",
    val joinedAt: String = "",
    val muted: Boolean = false,
    val sharingScreen: Boolean = false,
    /** A camera is published and not muted (absent on a server without cameras in rooms: false). */
    val camera: Boolean = false,
    /** The person turned their sound off (chat.roomPresence); absent means no, as on an older server. Such a person is muted too. */
    val deafened: Boolean = false,
    /** What a bot says it does (since v2.5); null or absent for a person and for an older server. */
    val status: BotStatus? = null,
)

/** What a bot shows on its tile: the track it plays, and a page to open ([link] only when it is https). */
@Serializable
data class BotStatus(val text: String, val url: String? = null) {
    val link: String? get() = url?.takeIf { isHttpsLink(it) }
}

/** An address the app opens: https, with a host, no blank. */
fun isHttpsLink(url: String): Boolean {
    if (!url.startsWith("https://", ignoreCase = true) || url.any { it.isWhitespace() }) return false
    return url.substring(8).substringBefore('/').substringBefore('?').substringBefore('#').isNotEmpty()
}

@Serializable
data class ChatRoom(
    val id: String,
    val name: String,
    val access: String = "org",
    val limit: Int? = null,
    val createdBy: String? = null,
    val canJoin: Boolean = false,
    val canManage: Boolean = false,
    val memberIds: List<String> = emptyList(),
    val participants: List<ChatRoomParticipant> = emptyList(),
    /** v2.6: the caller took it off their own list (chat.setRoomSettings); absent from an older server: shown. */
    val hidden: Boolean = false,
) {
    val accessKind: RoomAccess get() = RoomAccess.of(access)

    /** Most people at once: the server's own ceiling when the room sets none. */
    val capacity: Int get() = limit ?: ROOM_LIMIT_MAX

    /** A `members` room the caller sees but may not enter: shown with a lock and no one in it. */
    val locked: Boolean get() = !canJoin
}

const val ROOM_LIMIT_MAX = 50
const val ROOM_LIMIT_MIN = 2
const val ROOM_NAME_MAX = 80

@Serializable
internal data class RoomsResponse(val rooms: List<ChatRoom> = emptyList())

@Serializable
internal data class RoomResponse(val room: ChatRoom)

/** What LiveKit's client needs to connect. [token] is a secret of the caller, good for one minute. */
@Serializable
data class ChatRoomJoin(val url: String, val token: String, val identity: String)

@Serializable
internal data class CreateRoomBody(val name: String, val access: String, val memberIds: List<String>? = null, val limit: Int? = null)

@Serializable
internal data class OkResponse(val ok: Boolean = true)

@Serializable
internal data class PresenceBody(val deafened: Boolean)

/** A member of the organisation, for the picker of a room's members (`chat.members`). */
@Serializable
data class RoomMember(
    val id: String,
    val username: String = "",
    val displayName: String? = null,
) {
    val label: String get() = displayName?.trim()?.takeIf { it.isNotEmpty() } ?: username
}

@Serializable
internal data class MembersResponse(val members: List<RoomMember> = emptyList())
