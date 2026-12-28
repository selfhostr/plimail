package io.selfhostr.plimail.feature.rooms

import android.app.Notification
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.SystemClock
import com.twilio.audioswitch.AudioDevice
import io.livekit.android.LiveKit
import io.livekit.android.RoomOptions
import io.livekit.android.events.RoomEvent
import io.livekit.android.renderer.TextureViewRenderer
import android.Manifest
import android.content.pm.PackageManager
import android.hardware.camera2.CameraManager
import androidx.core.content.ContextCompat
import io.livekit.android.room.track.video.CameraCapturerUtils
import io.livekit.android.room.track.video.CameraCapturerWithSize
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import livekit.org.webrtc.CameraVideoCapturer
import livekit.org.webrtc.RTCStatsReport
import livekit.org.webrtc.RendererCommon.ScalingType
import io.livekit.android.room.Room
import io.livekit.android.room.participant.Participant
import io.livekit.android.room.track.LocalAudioTrack
import io.livekit.android.room.track.LocalVideoTrack
import io.livekit.android.room.track.CameraPosition
import io.livekit.android.room.track.LocalAudioTrackOptions
import io.livekit.android.room.track.RemoteAudioTrack
import io.livekit.android.room.track.Track
import io.livekit.android.room.track.RemoteTrackPublication
import io.livekit.android.room.track.VideoTrack
import io.livekit.android.room.track.screencapture.ScreenCaptureParams
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import io.livekit.android.events.DisconnectReason as LkReason

/**
 * [RoomEngine] over LiveKit's Android SDK: the only class of the app that touches it (or WebRTC). One engine, one
 * call. [shareNotification] is the notification of the system's screen-capture service, drawn by the app.
 */
internal class LiveKitRoomEngine(
    context: Context,
    private val shareNotification: () -> Notification?,
) : RoomEngine {
    private val app = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val bus = MutableSharedFlow<EngineEvent>(extraBufferCapacity = 64)
    override val events: Flow<EngineEvent> = bus.asSharedFlow()

    private var room: Room? = null
    private var watch: Job? = null
    private var closed = false
    private var deafened = false

    /** The noise reduction the user wants; applied to the microphone when it is created and while it is open. */
    private var noiseReduction = true

    /** The microphone is open (published and not muted): the only time its live processing is touched. */
    private var micOpen = false
    private val volumes = mutableMapOf<String, Float>()
    private val bindings = mutableSetOf<Binding>()
    private var routeListener: ((List<AudioDevice>, AudioDevice?) -> Unit)? = null
    private var focusListener: AudioManager.OnAudioFocusChangeListener? = null

    override suspend fun connect(url: String, token: String, micAllowed: Boolean) {
        val r = LiveKit.create(app, RoomOptions(adaptiveStream = true, dynacast = true))
        room = r
        r.audioTrackCaptureDefaults = captureOptions(noiseReduction)
        watch = scope.launch { r.events.events.collect(::onEvent) }
        watchAudio(r)
        // Before connecting: a phone call may begin and end while the connection is being made.
        phoneWatch = scope.launch {
            while (isActive) {
                phone.edge(audioTaken())?.let { bus.tryEmit(EngineEvent.AudioFocus(lost = it)) }
                delay(WATCH_PERIOD_MS)
            }
        }
        try {
            r.connect(url, token)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            release()
            throw e
        }
        publish()
        videoWatch = scope.launch {
            while (isActive) {
                delay(WATCH_PERIOD_MS)
                runCatching { watchVideos() }
            }
        }
        // The microphone is not opened here: the manager does it once connected, with what the user asked meanwhile.
        if (!micAllowed) bus.tryEmit(EngineEvent.Notice(CallNotice.MicDenied))
    }

    private val watchdog = VideoWatchdog { SystemClock.elapsedRealtime() }
    private var videoWatch: Job? = null

    /** The pictures being subscribed again: off for a moment, and still on for whoever looks at them. */
    private val resubscribing = mutableSetOf<String>()

    /**
     * A call of the phone, beside the audio focus: a connection made during one is refused the focus, and Android then never
     * says that it ended.
     */
    private var phoneWatch: Job? = null
    private val phone = PhoneCallWatch()

    override fun audioTaken(): Boolean =
        (app.getSystemService(Context.AUDIO_SERVICE) as? AudioManager)?.mode == AudioManager.MODE_IN_CALL

    /**
     * Once a second, for each remote picture on screen: is it frozen by the media stack (see [VideoWatchdog])? Audio is
     * never touched, only the publication of that picture is unsubscribed and subscribed again.
     */
    private fun watchVideos() {
        // Every picture there is, on screen or not: one that scrolls away, or is off while subscribed again, keeps its tries.
        val there = room?.remoteParticipants?.values.orEmpty().flatMap { p -> p.videoTrackPublications.map { it.first.sid } }.toSet()
        // One reading for each picture, whatever the number of its views: the one on screen.
        for ((key, views) in bindings.toList().groupBy { it.remotePublication()?.sid }) {
            if (key == null) continue
            val b = views.lastOrNull { it.onScreen() }
            val pub = (b ?: views.last()).remotePublication() ?: continue
            val track = pub.track as? VideoTrack
            if (b == null || track == null || !pub.subscribed || pub.muted || key in resubscribing) {
                watchdog.check(key, VideoWatchdog.Sample(false, 0, 0))
                continue
            }
            track.getRTCStats { report: RTCStatsReport? ->
                // Not read: no sign.
                val packets = report?.statsMap?.values
                    ?.filter { it.type == "inbound-rtp" && it.members["kind"] == "video" }
                    ?.sumOf { (it.members["packetsReceived"] as? Number)?.toLong() ?: 0L } ?: return@getRTCStats
                scope.launch {
                    if (key in resubscribing || pub.track !== track) return@launch
                    val action = watchdog.check(key, VideoWatchdog.Sample(true, b.renderer.frames, packets))
                    if (action is VideoWatchdog.Action.Resubscribe) resubscribe(pub, key, action.attempt)
                }
            }
        }
        watchdog.retain(there)
    }

    private suspend fun resubscribe(pub: RemoteTrackPublication, key: String, attempt: Int) {
        android.util.Log.w("RoomEngine", "video frozen, subscribing again: $key, try $attempt")
        // The tile and its view stay while the track is gone: closed and made again, they would close the full screen too.
        resubscribing += key
        try {
            runCatching { pub.setSubscribed(false) }
            delay(RESUBSCRIBE_GAP_MS)
            runCatching { pub.setSubscribed(true) }
            withTimeoutOrNull(RESUBSCRIBE_WAIT_MS) { while (pub.track == null) delay(100) }
        } finally {
            resubscribing -= key
        }
        publish()
    }

    private fun watchAudio(r: Room) {
        val handler = r.audioSwitchHandler ?: return
        handler.preferredDeviceList = listOf(
            AudioDevice.BluetoothHeadset::class.java,
            AudioDevice.WiredHeadset::class.java,
            AudioDevice.Earpiece::class.java,
            AudioDevice.Speakerphone::class.java,
        )
        val routes: (List<AudioDevice>, AudioDevice?) -> Unit = { devices, selected ->
            bus.tryEmit(EngineEvent.Routes(devices.toRoutes(selected)))
            // The user's choice from before this connection, now that the phone lists it.
            pendingRoute?.let { kind -> scope.launch { if (pendingRoute == kind) selectRoute(kind) } }
        }
        routeListener = routes
        handler.registerAudioDeviceChangeListener(routes)
        val focus = AudioManager.OnAudioFocusChangeListener { change ->
            when (change) {
                AudioManager.AUDIOFOCUS_LOSS, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> bus.tryEmit(EngineEvent.AudioFocus(lost = true))
                AudioManager.AUDIOFOCUS_GAIN -> bus.tryEmit(EngineEvent.AudioFocus(lost = false))
            }
        }
        focusListener = focus
        handler.registerOnAudioFocusChangeListener(focus)
    }

    private fun List<AudioDevice>.toRoutes(selected: AudioDevice?): List<AudioRoute> =
        mapNotNull { d ->
            val kind = when (d) {
                is AudioDevice.Earpiece -> RouteKind.Earpiece
                is AudioDevice.Speakerphone -> RouteKind.Speaker
                is AudioDevice.BluetoothHeadset -> RouteKind.Bluetooth
                is AudioDevice.WiredHeadset -> RouteKind.Wired
                else -> return@mapNotNull null
            }
            AudioRoute(kind, d.name, selected == d)
        }

    private fun onEvent(e: RoomEvent) {
        when (e) {
            is RoomEvent.Disconnected -> onDisconnected(e.reason)
            is RoomEvent.Reconnecting -> bus.tryEmit(EngineEvent.State(connected = false))
            is RoomEvent.Reconnected -> {
                bus.tryEmit(EngineEvent.State(connected = true))
                publish()
            }
            is RoomEvent.TrackSubscribed -> {
                (e.track as? RemoteAudioTrack)?.let { applyVolume(e.participant.identity?.value, it) }
                publish()
            }
            is RoomEvent.ParticipantConnected, is RoomEvent.ParticipantDisconnected, is RoomEvent.ActiveSpeakersChanged,
            is RoomEvent.TrackMuted, is RoomEvent.TrackUnmuted, is RoomEvent.TrackPublished, is RoomEvent.TrackUnpublished,
            is RoomEvent.TrackUnsubscribed, is RoomEvent.ParticipantNameChanged,
            -> publish()
            else -> Unit
        }
    }

    private fun onDisconnected(reason: LkReason) {
        if (closed) return
        val problem = when (reason) {
            LkReason.CLIENT_INITIATED -> return
            LkReason.DUPLICATE_IDENTITY -> CallProblem.OtherDevice
            LkReason.PARTICIPANT_REMOVED -> CallProblem.Removed
            LkReason.ROOM_DELETED -> CallProblem.Deleted
            else -> CallProblem.Lost
        }
        closed = true
        release()
        bus.tryEmit(EngineEvent.Closed(problem))
    }

    private fun publish() {
        val r = room ?: return
        val people = buildList {
            val me = r.localParticipant
            add(person(me, local = true))
            r.remoteParticipants.values.forEach { add(person(it, local = false)) }
        }
        val shares = people.filter { it.sharing }.map { RoomShare(it.identity, it.identity, it.name, it.local) }
        bus.tryEmit(EngineEvent.Snapshot(RoomSnapshot(people, shares)))
        bindings.toList().forEach { it.bind() }
    }

    private fun person(p: Participant, local: Boolean): RoomPerson {
        val identity = p.identity?.value.orEmpty()
        val mic = p.getTrackPublication(Track.Source.MICROPHONE)
        return RoomPerson(
            identity = identity,
            name = p.name?.takeIf { it.isNotBlank() } ?: identity,
            local = local,
            muted = mic == null || mic.muted,
            hasMic = mic != null,
            speaking = p.isSpeaking,
            sharing = p.getTrackPublication(Track.Source.SCREEN_SHARE) != null,
            volume = volumes[identity] ?: 1f,
            bot = identity.startsWith("bot:"),
            camera = cameraShown(p, local),
            cameraRatio = cameraRatio(p),
        )
    }

    /** A camera picture is there to show: published, not muted, and for another person subscribed. */
    private fun cameraShown(p: Participant, local: Boolean): Boolean {
        val pub = p.getTrackPublication(Track.Source.CAMERA) ?: return false
        return !pub.muted && (local || pub.track != null || pub.sid in resubscribing)
    }

    private fun cameraRatio(p: Participant): Float {
        val d = p.getTrackPublication(Track.Source.CAMERA)?.dimensions ?: return 16f / 9f
        return if (d.width > 0 && d.height > 0) d.width.toFloat() / d.height else 16f / 9f
    }

    /** One camera change at a time: an off waits for the start in flight (the SDK's own lock does the same), never races it. */
    private val cameraLock = Mutex()

    /** The last wish for the camera: closed (true) until a start is asked. A flip that ends late reads it. */
    @Volatile
    private var cameraClosed = true

    /**
     * The camera track this engine made: a NEW one for each start (never the SDK's reused default track, whose publication
     * the SDK clears and republishes on its own), kept here so that closing never depends on finding a publication.
     */
    @Volatile
    private var cameraTrack: LocalVideoTrack? = null

    /** What Android says about the camera it opened: an error or a loss while the user wants it on stops it and says so. */
    private val cameraEvents = object : CameraVideoCapturer.CameraEventsHandler {
        override fun onCameraError(errorDescription: String?) = lost()

        override fun onCameraDisconnected() = lost()

        override fun onCameraFreezed(errorDescription: String?) {}

        override fun onCameraOpening(cameraName: String?) {}

        override fun onFirstFrameAvailable() {}

        override fun onCameraClosed() {}

        private fun lost() {
            if (!cameraClosed && cameraTrack != null) bus.tryEmit(EngineEvent.CameraError)
        }
    }

    override suspend fun setCamera(on: Boolean): CameraResult {
        // The wish is known at once, even while a start or a flip still holds the lock: they read it when they end.
        cameraClosed = !on
        return cameraLock.withLock {
            if (!on) {
                closeCamera()
                publish()
                return@withLock CameraResult.Off
            }
            openCamera()
        }
    }

    private suspend fun openCamera(): CameraResult {
        val r = room ?: return CameraResult.Failed
        val me = r.localParticipant
        if (cameraTrack != null) {
            // "On" only if the SDK still publishes it: a track the SDK or the server unpublished is closed and reopened.
            if (cameraStillPublished(me.getTrackPublication(Track.Source.CAMERA)?.track, cameraTrack)) return CameraResult.On
            closeCamera()
        }
        // An older server leaves the camera out of what a token may publish.
        val sources = me.permissions?.canPublishSources
        if (!sources.isNullOrEmpty() && Track.Source.CAMERA !in sources) return CameraResult.Unsupported
        // A phone can declare a camera and list none: the SDK would crash (an Error, not an Exception) on that.
        if (!app.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) || cameraCount() == 0) return CameraResult.NoCamera
        if (ContextCompat.checkSelfPermission(app, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return CameraResult.Denied
        return try {
            // 1280x720 at 30 fps, simulcast on: the SDK's own defaults, always the front camera first.
            val options = r.videoTrackCaptureDefaults.copy(position = CameraPosition.FRONT, deviceId = null)
            val (capturer, resolved) = CameraCapturerUtils.createCameraCapturer(app, options) ?: return CameraResult.NoCamera
            (capturer as? CameraCapturerWithSize)?.cameraEventsDispatchHandler?.registerHandler(cameraEvents)
            val track = me.createVideoTrack(name = "camera", capturer = capturer, options = resolved)
            cameraTrack = track
            track.startCapture()
            val published = me.publishVideoTrack(track)
            if (!published) {
                closeCamera()
                return CameraResult.Failed
            }
            publish()
            CameraResult.On
        } catch (e: CancellationException) {
            // Turned off while it started: nothing stays open.
            withContext(NonCancellable) { closeCamera() }
            throw e
        } catch (e: SecurityException) {
            closeCamera()
            CameraResult.Denied
        } catch (e: Exception) {
            // Whatever half-opened is closed: never a camera on that is shown off.
            closeCamera()
            CameraResult.Failed
        } catch (e: NotImplementedError) {
            closeCamera()
            CameraResult.NoCamera
        }
    }

    private fun cameraCount(): Int = try {
        (app.getSystemService(Context.CAMERA_SERVICE) as CameraManager).cameraIdList.size
    } catch (_: Exception) {
        0
    }

    override fun canFlipCamera(): Boolean = cameraCount() > 1

    /**
     * Stops the capture for good, whatever fails on the way, from the engine's OWN reference to the track: the capture first
     * (the light goes out), then the unpublish, the stop and the disposal. A track that is disposed is never published again
     * by the SDK's own republish after a reconnection, and a missing publication (the SDK clears them during that
     * reconnection) changes nothing.
     */
    private fun closeCamera() {
        val track = cameraTrack ?: return
        cameraTrack = null
        val me = room?.localParticipant
        closeAll(
            { track.stopCapture() },
            { me?.unpublishTrack(track, stopOnUnpublish = true) },
            { track.stop() },
            { track.dispose() },
        )
    }

    override suspend fun flipCamera(): Boolean = cameraLock.withLock {
        val track = cameraTrack ?: return@withLock false
        val want = if (track.options.position == CameraPosition.BACK) CameraPosition.FRONT else CameraPosition.BACK
        try {
            track.switchCamera(position = want)
            // The switch finishes on the capture's own thread: the position only changes once the first frame came.
            var waited = 0L
            while (track.options.position != want && waited < FLIP_WAIT_MS) {
                delay(100)
                waited += 100
            }
            val flipped = track.options.position == want
            if (closed || cameraClosed) {
                // Turned off meanwhile: the switch must not leave a capture running (the off that follows disposes it).
                runCatching { track.stopCapture() }
            } else if (!flipped) {
                // A failed switch leaves the old camera filming: if it was stopped on the way, it is started again.
                runCatching { track.startCapture() }
            }
            publish()
            flipped
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (!closed && !cameraClosed) runCatching { track.startCapture() }
            false
        }
    }

    override fun createCameraView(context: Context, identity: String, fill: Boolean): ShareView {
        val renderer = CountingRenderer(context)
        room?.initVideoRenderer(renderer)
        renderer.setScalingType(if (fill) ScalingType.SCALE_ASPECT_FILL else ScalingType.SCALE_ASPECT_FIT)
        val binding = Binding(identity, renderer, Track.Source.CAMERA)
        reclaimRenderers()
        bindings += binding
        binding.bind()
        return ShareView(renderer) {
            bindings -= binding
            binding.drop()
        }
    }

    override fun disconnect() {
        if (closed) return
        closed = true
        release()
    }

    private fun release() {
        watch?.cancel()
        videoWatch?.cancel()
        phoneWatch?.cancel()
        cameraClosed = true
        closeCamera()
        val r = room
        room = null
        if (r != null) {
            r.audioSwitchHandler?.let { h ->
                routeListener?.let(h::unregisterAudioDeviceChangeListener)
                focusListener?.let(h::unregisterOnAudioFocusChangeListener)
            }
            bindings.toList().forEach { it.drop() }
            runCatching { r.disconnect() }
            runCatching { r.release() }
        }
        scope.cancel()
    }

    override suspend fun setMic(on: Boolean): Boolean {
        val r = room ?: return false
        return try {
            // The device-level mute first: a microphone LiveKit republishes after an outage comes back silent until
            // the user opens it, even when no publication existed yet at the time of the mute.
            r.setMicrophoneMute(!on)
            val done = r.localParticipant.setMicrophoneEnabled(on)
            micOpen = on && done
            // A track kept from before (muted, then opened) has the processing of the time it was made: bring it up to date.
            if (micOpen) syncProcessing(r)
            publish()
            // Closing a microphone that is not published reports false: only opening can fail.
            if (on && !done) {
                bus.tryEmit(EngineEvent.Notice(CallNotice.MicFailed))
                return false
            }
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: SecurityException) {
            bus.tryEmit(EngineEvent.Notice(CallNotice.MicDenied))
            false
        } catch (e: Exception) {
            bus.tryEmit(EngineEvent.Notice(CallNotice.MicFailed))
            false
        }
    }

    override suspend fun setNoiseReduction(on: Boolean): Boolean {
        val r = room
        if (r == null) {
            noiseReduction = on
            return true
        }
        val next = captureOptions(on)
        val pub = r.localParticipant.getTrackPublication(Track.Source.MICROPHONE)
        val track = pub?.track as? LocalAudioTrack
        // Live, on the open microphone only: LocalAudioTrack.applyOptions changes the capture processing of the track in
        // place (no new track, no republish, the mute state untouched). A closed microphone is not touched at all: the
        // new setting is applied when it opens ([syncProcessing]); a track made later is made with it.
        if (micOpen && pub?.muted == false && track != null && track.applyOptions(next).isFailure) return false
        noiseReduction = on
        r.audioTrackCaptureDefaults = next
        return true
    }

    private fun syncProcessing(r: Room) {
        val track = r.localParticipant.getTrackPublication(Track.Source.MICROPHONE)?.track as? LocalAudioTrack ?: return
        val want = captureOptions(noiseReduction)
        if (track.options != want) track.applyOptions(want)
    }

    override suspend fun health(): EngineHealth? {
        val r = room ?: return null
        suspend fun packets(track: io.livekit.android.room.track.Track, type: String, member: String, kind: String): Long? {
            val report = withTimeoutOrNull(STATS_TIMEOUT_MS) { track.getRTCStats() } ?: return null
            return report.statsMap.values
                .filter { it.type == type && it.members["kind"] == kind }
                .sumOf { (it.members[member] as? Number)?.toLong() ?: 0L }
        }
        val micTrack = r.localParticipant.getTrackPublication(Track.Source.MICROPHONE)?.track as? LocalAudioTrack
        // A reading that fails is no reading: the caller judges nothing from it.
        val sent = if (micTrack == null) 0L else packets(micTrack, "outbound-rtp", "packetsSent", "audio") ?: return null
        val camTrack = cameraTrack
        val camPublished = camTrack != null && r.localParticipant.getTrackPublication(Track.Source.CAMERA) != null
        val camSent = if (camTrack == null || !camPublished) 0L else packets(camTrack, "outbound-rtp", "packetsSent", "video") ?: return null
        var open = 0
        var received = 0L
        for (p in r.remoteParticipants.values) {
            // A bot may stop sending when it plays nothing: it never counts as someone who is open, but what it sends is received.
            val bot = p.identity?.value?.startsWith("bot:") == true
            for ((pub, track) in p.audioTrackPublications) {
                val t = track as? RemoteAudioTrack ?: continue
                if (!pub.subscribed) continue
                if (!bot && !pub.muted) open++
                received += packets(t, "inbound-rtp", "packetsReceived", "audio") ?: return null
            }
            for ((pub, track) in p.videoTrackPublications) {
                val t = track as? io.livekit.android.room.track.RemoteVideoTrack ?: continue
                if (!pub.subscribed) continue
                // A camera nobody looks at here is not sent (adaptive stream): its silence says nothing.
                if (!bot && !pub.muted && pub.source == Track.Source.CAMERA && bindings.any { it.source == Track.Source.CAMERA && it.identity == p.identity?.value && it.onScreen() }) open++
                received += packets(t, "inbound-rtp", "packetsReceived", "video") ?: return null
            }
        }
        return EngineHealth(micPublished = micTrack != null, micSent = sent, camPublished = camPublished, camSent = camSent, othersOpen = open, received = received)
    }

    override fun setDeafened(on: Boolean) {
        deafened = on
        room?.setSpeakerMute(on)
    }

    override fun setVolume(identity: String, volume: Float) {
        volumes[identity] = volume.coerceIn(0f, 1f)
        val p = room?.remoteParticipants?.values?.firstOrNull { it.identity?.value == identity } ?: return
        p.audioTrackPublications.forEach { (_, track) -> (track as? RemoteAudioTrack)?.let { applyVolume(identity, it) } }
        publish()
    }

    private fun applyVolume(identity: String?, track: RemoteAudioTrack) {
        track.setVolume((volumes[identity] ?: 1f).toDouble())
    }

    /** The output the user chose and the phone does not list (yet): taken when it does. */
    @Volatile
    private var pendingRoute: RouteKind? = null

    override fun selectRoute(kind: RouteKind) {
        pendingRoute = kind
        val handler = room?.audioSwitchHandler ?: return
        val device = handler.availableAudioDevices.firstOrNull { d ->
            when (kind) {
                RouteKind.Earpiece -> d is AudioDevice.Earpiece
                RouteKind.Speaker -> d is AudioDevice.Speakerphone
                RouteKind.Bluetooth -> d is AudioDevice.BluetoothHeadset
                RouteKind.Wired -> d is AudioDevice.WiredHeadset
            }
        }
        // Not listed: the phone goes on choosing by itself.
        if (device == null) return
        pendingRoute = null
        handler.selectDevice(device)
    }

    override suspend fun startShare(grant: Intent): Boolean {
        val r = room ?: return false
        return try {
            val done = r.localParticipant.setScreenShareEnabled(
                true,
                ScreenCaptureParams(
                    mediaProjectionPermissionResultData = grant,
                    notificationId = SHARE_NOTIFICATION_ID,
                    notification = shareNotification(),
                    onStop = { bus.tryEmit(EngineEvent.ShareEnded) },
                ),
            )
            publish()
            if (!done) {
                bus.tryEmit(EngineEvent.Notice(CallNotice.ShareFailed))
                return false
            }
            true
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            bus.tryEmit(EngineEvent.Notice(CallNotice.ShareFailed))
            false
        }
    }

    override suspend fun stopShare() {
        val r = room ?: return
        runCatching { r.localParticipant.setScreenShareEnabled(false) }
        publish()
    }

    override fun createShareView(context: Context, shareId: String): ShareView {
        val renderer = CountingRenderer(context)
        val r = room
        r?.initVideoRenderer(renderer)
        val binding = Binding(shareId, renderer)
        reclaimRenderers()
        bindings += binding
        binding.bind()
        return ShareView(renderer) {
            bindings -= binding
            binding.drop()
        }
    }

    /**
     * Lets go of renderers nobody holds any more (a view whose screen was destroyed without its release, as a recreated
     * activity may leave): each one owns an EGL context and a render thread, and a process that runs out of them shows
     * black pictures until it restarts. A picture on screen is never taken, however many there are.
     */
    private fun reclaimRenderers() {
        val now = SystemClock.elapsedRealtime()
        val all = bindings.toList()
        val infos = all.mapIndexed { i, b -> RendererInfo(i, now - b.looseSince, b.attached()) }
        renderersToDrop(infos).forEach {
            val b = all[it]
            android.util.Log.w("RoomEngine", "renderer reclaimed (live ${all.size})")
            bindings -= b
            b.drop()
        }
    }

    /** One view showing one person's share: bound to the track while there is one. */
    private inner class Binding(
        val identity: String,
        val renderer: CountingRenderer,
        val source: Track.Source = Track.Source.SCREEN_SHARE,
    ) {
        private var track: VideoTrack? = null

        /** When the view was made, or last left its window: how long it has been out of one, when it is not attached. */
        var looseSince = SystemClock.elapsedRealtime()
            private set

        init {
            renderer.addOnAttachStateChangeListener(object : android.view.View.OnAttachStateChangeListener {
                override fun onViewAttachedToWindow(v: android.view.View) = Unit
                override fun onViewDetachedFromWindow(v: android.view.View) {
                    looseSince = SystemClock.elapsedRealtime()
                }
            })
        }

        fun attached() = renderer.isAttachedToWindow

        fun onScreen() = attached() && renderer.isShown

        /** The publication of another person this view shows (null for the local person, who is not subscribed to). */
        fun remotePublication(): RemoteTrackPublication? {
            val r = room ?: return null
            val p = r.remoteParticipants.values.firstOrNull { it.identity?.value == identity } ?: return null
            return p.getTrackPublication(source) as? RemoteTrackPublication
        }

        fun bind() {
            val r = room ?: return
            val p: Participant? = if (r.localParticipant.identity?.value == identity) r.localParticipant
            else r.remoteParticipants.values.firstOrNull { it.identity?.value == identity }
            val pub = p?.getTrackPublication(source)
            val next = (pub?.track as? VideoTrack)?.takeIf { source != Track.Source.CAMERA || !pub.muted }
            // The own front camera is mirrored for its owner only (a mirror in front of the face); the back one is not.
            if (source == Track.Source.CAMERA) {
                renderer.setMirror(p === r.localParticipant && (next as? LocalVideoTrack)?.options?.position != CameraPosition.BACK)
            }
            if (next === track) return
            track?.removeRenderer(renderer)
            track = next
            next?.addRenderer(renderer)
        }

        fun drop() {
            track?.removeRenderer(renderer)
            track = null
            runCatching { renderer.release() }
        }
    }

    companion object {
        const val SHARE_NOTIFICATION_ID = 7411

        /** How long a switch of camera may take before it counts as failed (the old camera goes on filming). */
        const val FLIP_WAIT_MS = 3_000L

        /** How often the pictures are looked at, and how long a subscription stays off before it is asked for again. */
        const val WATCH_PERIOD_MS = 1_000L
        const val STATS_TIMEOUT_MS = 2_000L
        const val RESUBSCRIBE_GAP_MS = 700L
        const val RESUBSCRIBE_WAIT_MS = 5_000L
    }
}

/**
 * What the microphone's capture is asked to do. Echo cancellation and gain control stay on as before (the SDK's own
 * defaults). The switch drives the noise suppressor (the phone's own when it has one, else WebRTC's), the high-pass filter
 * and the typing noise detection, which the SDK only reads when a track is made.
 */
internal fun captureOptions(noiseReduction: Boolean) = LocalAudioTrackOptions(
    noiseSuppression = noiseReduction,
    echoCancellation = true,
    autoGainControl = true,
    highPassFilter = noiseReduction,
    typingNoiseDetection = noiseReduction,
)

/** Whether the phone's own call began (true) or ended (false) since the last reading; null when nothing changed. */
internal class PhoneCallWatch {
    private var busy = false

    fun edge(now: Boolean): Boolean? {
        if (now == busy) return null
        busy = now
        return now
    }
}

/** Runs every step, each one guarded: a step that throws never keeps the next from running (the capture stops first, whatever follows). */
internal fun closeAll(vararg steps: () -> Unit) {
    for (step in steps) runCatching(step)
}

/** The camera the engine made is still the one the room publishes (a missing or another publication means it is not). */
internal fun cameraStillPublished(published: Any?, mine: Any?): Boolean = mine != null && published === mine

/** One live video renderer, as [renderersToDrop] sees it. */
internal data class RendererInfo(val id: Int, val looseMs: Long, val attached: Boolean)

/** A view is given this long out of a window (since it was made, or left one) before it counts as abandoned. */
internal const val RENDERER_ATTACH_GRACE_MS = 5_000L

/**
 * Which renderers to let go of before one more is made: only the abandoned ones, out of any window past the grace. One on
 * screen would turn black, and one just made is about to be on screen (a grid makes all its tiles before attaching any).
 */
internal fun renderersToDrop(live: List<RendererInfo>): List<Int> =
    live.filter { !it.attached && it.looseMs > RENDERER_ATTACH_GRACE_MS }.map { it.id }

/** The view of a remote picture, counting the frames it is given (what the watchdog reads; static screens give few). */
internal class CountingRenderer(context: Context) : TextureViewRenderer(context) {
    @Volatile
    var frames = 0L
        private set

    override fun onFrame(frame: livekit.org.webrtc.VideoFrame) {
        frames++
        super.onFrame(frame)
    }
}
