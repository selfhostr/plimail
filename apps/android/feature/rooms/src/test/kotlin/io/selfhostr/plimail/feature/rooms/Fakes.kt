package io.selfhostr.plimail.feature.rooms

import android.content.Context
import android.content.Intent
import android.view.View
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.serialization.json.JsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import retrofit2.Response

/** A media client that does nothing but what the test tells it: the seam [RoomEngine] exists for this. */
internal class FakeRoomEngine : RoomEngine {
    private val bus = MutableSharedFlow<EngineEvent>(extraBufferCapacity = 64)
    override val events: Flow<EngineEvent> = bus

    var connectError: Exception? = null
    var micOpens = true
    val calls = mutableListOf<String>()
    var micOn = false
    var isDeaf = false
    val volumes = mutableMapOf<String, Float>()
    var route: RouteKind? = null
    var sharing = false

    fun emit(event: EngineEvent) {
        bus.tryEmit(event)
    }

    override suspend fun connect(url: String, token: String, micAllowed: Boolean) {
        calls += "connect:$url:$token:$micAllowed"
        connectError?.let { throw it }
        if (micAllowed && micOpens) micOn = true
    }

    override fun disconnect() {
        calls += "disconnect"
    }

    override suspend fun setMic(on: Boolean): Boolean {
        calls += "mic:$on"
        if (on && !micOpens) return false
        micOn = on
        return true
    }

    override fun setDeafened(on: Boolean) {
        calls += "deafen:$on"
        isDeaf = on
    }

    override fun setVolume(identity: String, volume: Float) {
        volumes[identity] = volume
    }

    override fun selectRoute(kind: RouteKind) {
        route = kind
    }

    override suspend fun startShare(grant: Intent): Boolean {
        sharing = true
        calls += "share:start"
        return true
    }

    override suspend fun stopShare() {
        sharing = false
        calls += "share:stop"
    }

    override fun createShareView(context: Context, shareId: String): ShareView = ShareView(View(context)) {}
}

internal class FakeHost : CallHost {
    var starts = 0
    var stops = 0
    override fun start() {
        starts++
    }

    override fun stop() {
        stops++
    }
}

private val json = "application/json".toMediaType()

internal fun <T> ok(body: T): Response<T> = Response.success(body)

internal fun <T> failure(status: Int, code: String, error: String = "x"): Response<T> =
    Response.error(status, """{"error":"$error","code":"$code"}""".toResponseBody(json))

/** The room routes with canned answers, recording what was sent. */
internal class FakeRoomsApi : RoomsApi {
    var rooms: Response<RoomsResponse> = ok(RoomsResponse(emptyList()))
    var join: Response<ChatRoomJoin> = ok(ChatRoomJoin("wss://rtc.example.test", "jwt", "u1"))
    var create: Response<RoomResponse>? = null
    var update: Response<RoomResponse>? = null
    var delete: Response<OkResponse> = ok(OkResponse())
    var mute: Response<OkResponse> = ok(OkResponse())
    var remove: Response<OkResponse> = ok(OkResponse())
    var members: Response<MembersResponse> = ok(MembersResponse(emptyList()))
    val sent = mutableListOf<String>()
    var createBody: CreateRoomBody? = null
    var updateBody: JsonObject? = null

    override suspend fun rooms(): Response<RoomsResponse> = rooms

    override suspend fun create(body: CreateRoomBody): Response<RoomResponse> {
        createBody = body
        return create ?: ok(RoomResponse(ChatRoom("new", body.name, body.access, body.limit, canJoin = true, canManage = true)))
    }

    override suspend fun update(id: String, body: JsonObject): Response<RoomResponse> {
        updateBody = body
        return update ?: ok(RoomResponse(ChatRoom(id, "x", canJoin = true, canManage = true)))
    }

    override suspend fun delete(id: String): Response<OkResponse> {
        sent += "delete:$id"
        return delete
    }

    override suspend fun join(id: String): Response<ChatRoomJoin> {
        sent += "join:$id"
        return join
    }

    override suspend fun mute(id: String, identity: String): Response<OkResponse> {
        sent += "mute:$id:$identity"
        return mute
    }

    override suspend fun remove(id: String, identity: String): Response<OkResponse> {
        sent += "remove:$id:$identity"
        return remove
    }

    override suspend fun members(): Response<MembersResponse> = members
}

internal val noTicks = RoomTicks { emptyFlow() }

internal fun person(id: String, name: String = id, local: Boolean = false, muted: Boolean = false, speaking: Boolean = false, sharing: Boolean = false) =
    RoomPerson(id, name, local, muted, speaking, sharing)
