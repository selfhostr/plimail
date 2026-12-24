package io.selfhostr.plimail.feature.rooms

import android.content.Context
import android.content.Intent
import android.view.View
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.sync.withLock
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

    /** The engine answers yes to an opening but nothing gets published (a late failure, a token that did not allow it). */
    var publishNothing = false
    var isDeaf = false
    val volumes = mutableMapOf<String, Float>()
    var route: RouteKind? = null
    var sharing = false

    /** The local microphone has a publication, as in LiveKit: none at first, one once it was opened. */
    var published = false
    private var others: List<RoomPerson> = emptyList()
    private var shares: List<RoomShare> = emptyList()

    /** Held while the engine connects. */
    var connectGate: CompletableDeferred<Unit>? = null

    /** The phone is in a call of its own. */
    var taken = false

    override fun audioTaken() = taken

    /** Held while a microphone change is "in flight" (a slow setMicrophoneEnabled). */
    var micGate: CompletableDeferred<Unit>? = null

    fun emit(event: EngineEvent) {
        if (event is EngineEvent.Snapshot) {
            others = event.snapshot.people.filter { !it.local }
            shares = event.snapshot.shares
        }
        bus.tryEmit(event)
    }

    /** What the engine publishes of the local person, as the real one does after each change. */
    fun snapshotLocal(muted: Boolean = !micOn, hasMic: Boolean = published) {
        bus.tryEmit(EngineEvent.Snapshot(RoomSnapshot(listOf(RoomPerson(identity = "u1", name = "Moi", local = true, muted = muted, speaking = false, sharing = false, hasMic = hasMic, camera = filming && !publicationLost)) + others, shares)))
    }

    /** The device-level mute of the audio module: what really decides whether sound leaves the phone. */
    var deviceMuted = false

    /** Sound leaves the phone. */
    val sending: Boolean get() = published && micOn && !deviceMuted

    fun drop() {
        emit(EngineEvent.State(false))
    }

    /** The engine is back from a full reconnect with no publication; LiveKit republishes a moment later (see [republish]). */
    fun back() {
        emit(EngineEvent.State(true))
        published = false
        micOn = false
        snapshotLocal(muted = true, hasMic = false)
    }

    /** A full reconnect: the engine drops, comes back without the publication. */
    fun fullReconnect() {
        drop()
        back()
    }

    fun republish(muted: Boolean) {
        published = true
        micOn = !muted
        snapshotLocal(muted = muted, hasMic = true)
    }

    override suspend fun connect(url: String, token: String, micAllowed: Boolean) {
        calls += "connect:$url:$token:$micAllowed"
        connectGate?.await()
        connectError?.let { throw it }
        // As in the real engine: connected, no microphone track yet.
        snapshotLocal(muted = true, hasMic = false)
    }

    override fun disconnect() {
        calls += "disconnect"
    }

    override suspend fun setMic(on: Boolean): Boolean {
        calls += "mic:$on"
        deviceMuted = !on
        micGate?.await()
        if (on && !micOpens) return false
        micOn = on
        if (on && !publishNothing) published = true
        snapshotLocal()
        return true
    }

    /** The packets of the wire: the microphone's grow while it is open, unless the negotiation is stuck. */
    var stuck = false

    /** Only the microphone's packets are held back; the camera's leave. */
    var micStuck = false
    var camStuck = false
    var sent = 0L
    var camSent = 0L

    /** Other people's open microphones; what they send is received (the others are heard, even in the stuck fault). */
    var othersOpen = 0

    /** Those others send nothing at all (a published microphone that stays silent). */
    var remoteSilent = false
    var received = 0L
    var healthReads = 0

    /** Held while the statistics are read; [healthFails]: they cannot be. */
    var healthGate: CompletableDeferred<Unit>? = null
    var healthFails = false

    override suspend fun health(): EngineHealth? {
        healthReads++
        healthGate?.await()
        if (healthFails) return null
        if (!stuck) {
            if (sending && !micStuck) sent += 50
            if (filming && !camStuck) camSent += 30
        }
        if (othersOpen > 0 && !remoteSilent) received += 80
        return EngineHealth(micPublished = published, micSent = sent, camPublished = filming, camSent = camSent, othersOpen = othersOpen, received = received)
    }

    /** What the engine applied last, and whether it refuses the next change. */
    var noise = true
    var noiseFails = false

    override suspend fun setNoiseReduction(on: Boolean): Boolean {
        calls += "noise:$on"
        if (noiseFails) return false
        noise = on
        return true
    }

    /** The camera films (the light is on). */
    var filming = false
    var cameraResult = CameraResult.On

    /** Answers of the next starts, one each, before [cameraResult] applies again. */
    val cameraResults = ArrayDeque<CameraResult>()
    var cameraGate: CompletableDeferred<Unit>? = null
    var front = true
    var flipOk = true

    /** The SDK lost its publication (a full reconnection clears them): the snapshots never show the camera, the capture runs. */
    var publicationLost = false

    /** Android refuses the capture: the start answers on, nothing films. */
    var captureRefused = false
    var flippable = true

    /** What the fake knows of the real engine: the capture opens first, then the publication; an off always closes the capture. */
    override suspend fun setCamera(on: Boolean): CameraResult {
        calls += "camera:$on"
        // One change at a time, in the order asked, as the real engine's lock does.
        return cameraLock.withLock {
            if (!on) {
                filming = false
                snapshotLocal()
                return@withLock CameraResult.Off
            }
            val result = cameraResults.removeFirstOrNull() ?: cameraResult
            if (result == CameraResult.On && !captureRefused) filming = true
            try {
                cameraGate?.await()
            } catch (e: kotlinx.coroutines.CancellationException) {
                // Cancelled while it opened: the real engine closes the capture it had opened, which takes a moment.
                filming = false
                kotlinx.coroutines.withContext(kotlinx.coroutines.NonCancellable) { kotlinx.coroutines.yield() }
                throw e
            }
            snapshotLocal()
            result
        }
    }

    private val cameraLock = kotlinx.coroutines.sync.Mutex()

    override suspend fun flipCamera(): Boolean {
        calls += "flip"
        if (flipOk) front = !front
        return flipOk
    }

    override fun canFlipCamera(): Boolean = flippable

    override fun createCameraView(context: Context, identity: String, fill: Boolean): ShareView = ShareView(View(context)) {}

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
    var allowed = true
    override fun start(): Boolean {
        starts++
        return allowed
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

    /** What chat.roomPresence answers, one per ask (the last one repeats); the asks are in [presenceSent]. */
    var presenceAnswers: List<Response<OkResponse>> = listOf(ok(OkResponse()))
    val presenceSent = mutableListOf<Pair<String, Boolean>>()
    var createBody: CreateRoomBody? = null
    var updateBody: JsonObject? = null

    var roomsAsked = 0

    /** Answers of the next joins, one each, before [join] applies again; an exception stands for no network. */
    val joinFailures = ArrayDeque<Exception>()
    var joinGate: CompletableDeferred<Unit>? = null

    override suspend fun rooms(): Response<RoomsResponse> {
        roomsAsked++
        return rooms
    }

    var settings: Response<kotlinx.serialization.json.JsonObject> = ok(kotlinx.serialization.json.JsonObject(emptyMap()))
    var preferences: Response<kotlinx.serialization.json.JsonObject> = ok(kotlinx.serialization.json.JsonObject(emptyMap()))
    val settingsSent = mutableListOf<Pair<String, kotlinx.serialization.json.JsonObject>>()

    override suspend fun setSettings(id: String, body: JsonObject): Response<kotlinx.serialization.json.JsonObject> {
        settingsSent += id to body
        return settings
    }

    override suspend fun preferences(): Response<kotlinx.serialization.json.JsonObject> = preferences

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
        joinGate?.await()
        joinFailures.removeFirstOrNull()?.let { throw it }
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

    override suspend fun presence(id: String, body: PresenceBody): Response<OkResponse> {
        presenceSent += id to body.deafened
        return presenceAnswers[(presenceSent.size - 1).coerceAtMost(presenceAnswers.lastIndex)]
    }

    override suspend fun members(): Response<MembersResponse> = members
}

internal val noTicks = RoomTicks { emptyFlow() }

internal fun person(id: String, name: String = id, local: Boolean = false, muted: Boolean = false, speaking: Boolean = false, sharing: Boolean = false) =
    RoomPerson(identity = id, name = name, local = local, muted = muted, speaking = speaking, sharing = sharing)
