package io.selfhostr.plimail.feature.rooms

import android.content.Context
import android.content.Intent
import android.view.View
import kotlinx.coroutines.flow.Flow

// The seam between the call (CallManager) and the media client. LiveKit's SDK sits behind [RoomEngine]
// (LiveKitRoomEngine); the tests use a fake. Nothing here knows LiveKit.

/** Why a call ended or could not start. */
enum class CallProblem {
    /** `chat_room_full`. */
    Full,

    /** `chat_room_forbidden`. */
    Forbidden,

    /** `chat_not_found`: the room is gone, or the user lost it. */
    Gone,

    /** `chat_rooms_unreachable`, a 5xx, or no network: the audio server does not answer. */
    Unreachable,

    /** `chat_rooms_unavailable`: this server has no voice rooms. */
    Unavailable,

    /** A manager took the user out. */
    Removed,

    /** The room was deleted while the user was in it. */
    Deleted,

    /** The user entered a room from another device. */
    OtherDevice,

    /** The connection was lost for good. */
    Lost,

    /** 429: too many joins. */
    Busy,
    Failed,
}

/** Something that went wrong without ending the call. */
enum class CallNotice {
    MicDenied, NoMic, MicFailed, ShareDenied, ShareFailed, NotificationsOff, ActionFailed, NoiseFailed,
    CameraDenied, NoCamera, CameraFailed, CameraUnsupported,

    /** The phone's screen was being shared when the call was joined again: the sharing did not come along. */
    ShareStopped,

    /** Connected, and the microphone or the camera does not pass (the call was repaired twice): the notice offers to rejoin. */
    StuckMic, StuckCamera;

    val stuck: Boolean get() = this == StuckMic || this == StuckCamera
}

/**
 * Packets of the call, from the media statistics of this connection: what the own microphone and camera tracks sent (when
 * published), how many other people's microphones and cameras should arrive ([othersOpen]: subscribed, not muted by their
 * sender, and for a camera on screen here: the server sends no other),
 * and the packets received on every remote track, of any kind ([received]).
 */
data class EngineHealth(
    val micPublished: Boolean,
    val micSent: Long,
    val camPublished: Boolean = false,
    val camSent: Long = 0,
    val othersOpen: Int = 0,
    val received: Long = 0,
)

/** How a camera change ended. [Off] and [On] are the states now; the others leave the camera off. */
enum class CameraResult { On, Off, Denied, NoCamera, Unsupported, Failed }

/** One person of the room as the media client sees it. */
data class RoomPerson(
    val identity: String,
    val name: String,
    val local: Boolean,
    /** No open microphone. */
    val muted: Boolean,
    /**
     * The microphone has a publication. False just after joining and just after a full reconnect, while the track is
     * not there yet: "no track yet" says nothing about whether the person is muted.
     */
    val hasMic: Boolean = true,
    val speaking: Boolean,
    val sharing: Boolean,
    /** 0 to 1, what the user chose for this person (1 for themself and by default). */
    val volume: Float = 1f,
    val bot: Boolean = false,
    /** A camera picture is on: published, not muted, and (for another person) subscribed. */
    val camera: Boolean = false,
    /** Width over height of that picture; 16:9 when it is not known yet. */
    val cameraRatio: Float = 16f / 9f,
    /** Their sound is off, as the server says (for the local person: what they chose, at once). Shown instead of "muted". */
    val deafened: Boolean = false,
)

/** What the sound badge of a person shows: nothing, a crossed-out microphone, or (instead of it) crossed-out headphones. */
enum class SoundBadge { None, Muted, Deafened }

/** A deafened person is muted too: the headphones replace the microphone, never both. */
fun RoomPerson.soundBadge(): SoundBadge = when {
    deafened -> SoundBadge.Deafened
    muted -> SoundBadge.Muted
    else -> SoundBadge.None
}

fun ChatRoomParticipant.soundBadge(): SoundBadge = when {
    deafened -> SoundBadge.Deafened
    muted -> SoundBadge.Muted
    else -> SoundBadge.None
}

/**
 * The people of the call with the sound state: others as the server last said ([remote], identities), the local person as
 * they chose ([own], shown at once). The same list comes back when nothing changes.
 */
internal fun withDeafened(people: List<RoomPerson>, remote: Set<String>, own: Boolean): List<RoomPerson> {
    fun want(p: RoomPerson) = if (p.local) own else p.identity in remote
    if (people.none { it.deafened != want(it) }) return people
    return people.map { p -> want(p).let { if (it != p.deafened) p.copy(deafened = it) else p } }
}

/** A screen shared in the room. */
data class RoomShare(val id: String, val identity: String, val name: String, val local: Boolean)

data class RoomSnapshot(val people: List<RoomPerson> = emptyList(), val shares: List<RoomShare> = emptyList())

/** Where the sound of the call comes out. */
enum class RouteKind { Earpiece, Speaker, Bluetooth, Wired }

data class AudioRoute(val kind: RouteKind, val label: String, val selected: Boolean)

sealed interface EngineEvent {
    data class Snapshot(val snapshot: RoomSnapshot) : EngineEvent

    /** Back to [connected] or lost it for now (the client is trying again). */
    data class State(val connected: Boolean) : EngineEvent

    /** The call is over and the client will not come back; [reason] says why. */
    data class Closed(val reason: CallProblem) : EngineEvent
    data class Notice(val notice: CallNotice) : EngineEvent

    /** The audio outputs changed (a headset plugged, a Bluetooth device gone), or the user chose one. */
    data class Routes(val routes: List<AudioRoute>) : EngineEvent

    /** The sound was taken from the call (a phone call, another app): the engine closed the microphone itself. */
    data class AudioFocus(val lost: Boolean) : EngineEvent

    /** The system's own stop of the screen share (button of the system, or the projection was revoked). */
    data object ShareEnded : EngineEvent

    /** Android refused or lost the camera (another app took it, the device failed): nothing films any more. */
    data object CameraError : EngineEvent
}

/** A video of a share put in a view; [release] gives the view's hold on the track back. */
class ShareView(val view: View, val release: () -> Unit)

interface RoomEngine {
    val events: Flow<EngineEvent>

    /** Throws when the media server cannot be reached. A refused microphone is a [CallNotice], not a failure. */
    suspend fun connect(url: String, token: String, micAllowed: Boolean)

    /** Leaves the room. No [EngineEvent.Closed] follows. */
    fun disconnect()

    /** Opens or closes the microphone; false when it could not be opened (a [CallNotice] has been sent). */
    suspend fun setMic(on: Boolean): Boolean

    /**
     * Turns the processing of the microphone's sound that holds back keyboard clicks and background noise on or off,
     * during the call or before [connect] (then it is only remembered). Never opens a closed microphone, never
     * republishes the track. False when it could not be done: the previous setting is then still the one in force.
     */
    suspend fun setNoiseReduction(on: Boolean): Boolean

    /** What really passes on the wire, from the media stack's statistics; null when it cannot be read. */
    suspend fun health(): EngineHealth? = null

    /**
     * Opens ([on]) or really stops (the capture ends, the light goes out) the phone's camera. Needs the CAMERA permission,
     * which the caller asked for. Independent of the microphone and the sound.
     */
    suspend fun setCamera(on: Boolean): CameraResult

    /** Front to back and back; false when it could not. */
    suspend fun flipCamera(): Boolean

    /** The phone has more than one camera: the switch is offered only then. */
    fun canFlipCamera(): Boolean

    /**
     * The picture of one person's camera in a view. [fill]: it covers the view (a tile); else it fits inside (full
     * screen). The own front camera is mirrored for its owner only.
     */
    fun createCameraView(context: Context, identity: String, fill: Boolean): ShareView

    /** The phone has the sound right now (a call of the phone): read once connected. */
    fun audioTaken(): Boolean = false

    /** Silences everyone locally. */
    fun setDeafened(on: Boolean)

    /** Before [connect] it is remembered, and applied to the person when they are heard. */
    fun setVolume(identity: String, volume: Float)

    /** An output that is not known yet is taken as soon as the phone lists it. */
    fun selectRoute(kind: RouteKind)

    /** [grant] is what the system's screen capture consent returned. */
    suspend fun startShare(grant: Intent): Boolean
    suspend fun stopShare()

    /** The video of a share, in a view the caller puts on screen. */
    fun createShareView(context: Context, shareId: String): ShareView
}

/** Makes a fresh engine for each call. */
fun interface RoomEngineFactory {
    fun create(): RoomEngine
}
