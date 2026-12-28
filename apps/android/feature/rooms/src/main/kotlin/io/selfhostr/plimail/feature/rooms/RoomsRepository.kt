package io.selfhostr.plimail.feature.rooms

import androidx.annotation.StringRes
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import java.io.IOException
import javax.inject.Inject
import javax.inject.Singleton

/** What went wrong with a room screen action, as one line; the server's English message is never shown. */
enum class RoomError(@StringRes val message: Int) {
    Network(R.string.rooms_error_network),
    Load(R.string.rooms_error_load),
    Exists(R.string.rooms_error_exists),
    TooMany(R.string.rooms_error_too_many),
    ManagerRequired(R.string.rooms_error_manager),
    Gone(R.string.rooms_error_gone),
    Save(R.string.rooms_error_save),
    Delete(R.string.rooms_error_delete),
    Unavailable(R.string.rooms_error_unavailable),
    Manage(R.string.rooms_error_manage),
    Hide(R.string.rooms_error_hide),
}

internal fun Throwable.toRoomError(fallback: RoomError): RoomError {
    if (this is IOException) return RoomError.Network
    if (this !is ApiException) return fallback
    return when (payload?.code) {
        "chat_room_exists" -> RoomError.Exists
        "chat_room_limit" -> RoomError.TooMany
        "chat_room_manager_required" -> RoomError.ManagerRequired
        "chat_not_found" -> RoomError.Gone
        "chat_rooms_unavailable" -> RoomError.Unavailable
        else -> fallback
    }
}

/** The reason a join failed, from what the server said. */
internal fun Throwable.toCallProblem(): CallProblem {
    if (this is IOException) return CallProblem.Unreachable
    if (this !is ApiException) return CallProblem.Failed
    return when (payload?.code) {
        "chat_room_full" -> CallProblem.Full
        "chat_room_forbidden" -> CallProblem.Forbidden
        "chat_not_found" -> CallProblem.Gone
        "chat_rooms_unreachable" -> CallProblem.Unreachable
        "chat_rooms_unavailable" -> CallProblem.Unavailable
        else -> when {
            status == 429 -> CallProblem.Busy
            status >= 500 -> CallProblem.Unreachable
            else -> CallProblem.Failed
        }
    }
}

/** The room routes behind plain calls. A failure is an `ApiException` (an answer) or an `IOException` (the network). */
@Singleton
internal class RoomsRepository @Inject constructor(private val api: RoomsApi) {
    suspend fun rooms(): List<ChatRoom> = api.rooms().bodyOrThrow().rooms

    suspend fun create(name: String, access: RoomAccess, memberIds: List<String>, limit: Int?): ChatRoom =
        api.create(
            CreateRoomBody(
                name = name.trim(),
                access = access.wire,
                memberIds = memberIds.takeIf { access != RoomAccess.Org },
                limit = limit,
            ),
        ).bodyOrThrow().room

    /** Every field is sent: the dialog edits the whole room. A [limit] of null clears it. */
    suspend fun update(id: String, name: String, access: RoomAccess, memberIds: List<String>, limit: Int?): ChatRoom {
        val body = buildJsonObject {
            put("name", JsonPrimitive(name.trim()))
            put("access", JsonPrimitive(access.wire))
            if (access != RoomAccess.Org) put("memberIds", JsonArray(memberIds.map(::JsonPrimitive)))
            put("limit", limit?.let(::JsonPrimitive) ?: JsonNull)
        }
        return api.update(id, body).bodyOrThrow().room
    }

    suspend fun setHidden(id: String, hidden: Boolean) {
        api.setSettings(id, buildJsonObject { put("hidden", JsonPrimitive(hidden)) }).bodyOrThrow()
    }

    /** `chatOrder.rooms` of the preferences; null when they cannot be read (the list then keeps the order it had). */
    suspend fun roomsOrder(): List<String>? = try {
        RoomsLists.orderOf(api.preferences().bodyOrThrow()["chatOrder"])
    } catch (e: kotlin.coroutines.cancellation.CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }

    suspend fun delete(id: String) {
        api.delete(id).bodyOrThrow()
    }

    suspend fun join(id: String): ChatRoomJoin = api.join(id).bodyOrThrow()

    suspend fun mute(id: String, identity: String) {
        api.mute(id, identity).bodyOrThrow()
    }

    suspend fun remove(id: String, identity: String) {
        api.remove(id, identity).bodyOrThrow()
    }

    /** Tells the room that the sound is off or on again. Returns false on a 404 (not known there yet, or an older server). */
    suspend fun presence(id: String, deafened: Boolean): Boolean {
        val r = api.presence(id, PresenceBody(deafened))
        if (r.code() == 404) return false
        r.bodyOrThrow()
        return true
    }

    suspend fun members(): List<RoomMember> = api.members().bodyOrThrow().members
}
