package io.selfhostr.plimail.feature.rooms

/**
 * Tells a call that says "connected" but carries no media from one that is merely quiet.
 *
 * Seen on the emulator: an SDP answer lost after the join leaves the negotiation stuck. The phone says connected with the
 * microphone on, the server says it is muted, nobody hears us. The publication exists, so a publication check cannot see
 * it; the packets can. The rules (corrected after the emulator check):
 *
 *  1. Our own sending is the main sign. Microphone open: its packets not growing for [STUCK_MS] ([CONFIRMED_MS] if the
 *     server also says muted). A silent microphone is no sign: the codec's discontinuous transmission keeps sending. Camera:
 *     its packets alone prove nothing (dynacast lets the server stop a video nobody watches); suspect only when the camera is
 *     on here, sends nothing for [STUCK_MS] AND the server's list, read after it was turned on, says camera off at least
 *     [CAMERA_READS] times in a row.
 *  2. The others' silence proves nothing once anything was received on this connection, from anyone. Only when we send
 *     nothing ourselves (microphone and camera closed), at least one other microphone or camera is open, and NOTHING was ever
 *     received since this connection was made, for [STUCK_MS]: one single silent rejoin, never a second, never a notice.
 *  3. The notice leaves when the sign that raised it recovers (our packets grow again), when the user closes what we were
 *     failing to send, and on leaving. Receiving does NOT remove it: in this fault the others are still heard.
 *  4. After a repair the new connection settles before it is judged: its counters start from zero, and the short wait does
 *     not apply during its first [SETTLE_MS] (the server's list is late).
 *
 * Never judged while joining, reconnecting, in a phone call, without network. After [MAX_REPAIRS] repairs by our own sending
 * in a row the verdict is [Verdict.GiveUp], once: the screen says the truth.
 */
internal class StuckCallDetector(private val clock: () -> Long) {
    /** One reading. [eligible]: connected, engine up, network up, no phone call, no change in flight, not rejoining. */
    data class Reading(
        val eligible: Boolean,
        /** The phone says the microphone is open (not muted, not deafened) and the engine has it published. */
        val micOpen: Boolean,
        val micSent: Long,
        /** The phone says the camera is on and the engine has it published. */
        val camOn: Boolean,
        val camSent: Long,
        /** Other people's microphones and cameras that are subscribed and not muted by their sender. */
        val othersOpen: Int,
        /** Packets received on every remote track of this connection, whatever its kind. */
        val received: Long,
        /** The server's list says this person is muted. */
        val serverMuted: Boolean,
        /** How many reads of the server's list in a row, since the camera was turned on, said this person has no camera. */
        val cameraOffReads: Int,
    )

    enum class Verdict { None, Repair, SilentRepair, GiveUp, Clear }

    private enum class Sign { Mic, Camera }

    private var connectedAt = 0L
    private var micStart = -1L
    private var camStart = -1L
    private var lastMic = -1L
    private var lastCam = -1L
    private var everReceived = false
    private var repairs = 0
    private var gaveUp = false
    private var silentUsed = false
    private var noticeSign: Sign? = null
    private var silentStart = -1L
    private var prevMic = false
    private var prevCam = false

    /** The camera is on and its packets have not grown for [STUCK_MS]: the server's list is worth reading. */
    @Synchronized
    fun cameraQuiet(): Boolean = camStart >= 0 && clock() - camStart >= STUCK_MS

    /** The number of the repair just asked for (1 or 2), for the log. */
    val attempt: Int get() = repairs

    /** A new connection was made (the join, a rejoin): its counters start from zero, and it settles before it is judged. */
    @Synchronized
    fun newConnection() {
        connectedAt = clock()
        micStart = -1
        camStart = -1
        lastMic = -1
        lastCam = -1
        silentStart = -1
        everReceived = false
    }

    @Synchronized
    fun check(r: Reading): Verdict {
        val now = clock()
        // What the user closed is no longer ours to fail at: the notice about it goes.
        if (!r.micOpen) {
            lastMic = -1
            micStart = -1
        }
        if (!r.camOn) {
            lastCam = -1
            camStart = -1
        }
        var clear = false
        if (noticeSign == Sign.Mic && !r.micOpen || noticeSign == Sign.Camera && !r.camOn) {
            noticeSign = null
            clear = true
            // The user closed what we failed to send: the count of repairs and the "gave up" state start again.
            repairs = 0
            gaveUp = false
        }
        if (!r.eligible) {
            micStart = -1
            camStart = -1
            silentStart = -1
            lastMic = -1
            lastCam = -1
            return if (clear) Verdict.Clear else Verdict.None
        }
        if (r.received > 0) everReceived = true
        // Something opened anew (closed before, open now) starts the count of repairs again from zero.
        if (r.micOpen && !prevMic || r.camOn && !prevCam) {
            repairs = 0
            gaveUp = false
        }
        prevMic = r.micOpen
        prevCam = r.camOn
        val micGrew = r.micOpen && lastMic >= 0 && r.micSent > lastMic
        val camGrew = r.camOn && lastCam >= 0 && r.camSent > lastCam
        val micFirst = r.micOpen && lastMic < 0
        val camFirst = r.camOn && lastCam < 0
        if (r.micOpen) lastMic = r.micSent
        if (r.camOn) lastCam = r.camSent
        if (micGrew) {
            micStart = now
            repairs = 0
            gaveUp = false
            if (noticeSign == Sign.Mic) {
                noticeSign = null
                clear = true
            }
        }
        if (camGrew) {
            camStart = now
            if (noticeSign == Sign.Camera) {
                noticeSign = null
                clear = true
            }
        }
        if (micFirst) micStart = now
        if (camFirst) camStart = now
        val settled = now - connectedAt >= SETTLE_MS
        var suspect: Sign? = null
        if (r.micOpen && !micGrew && !micFirst) {
            if (micStart < 0) micStart = now
            val need = if (r.serverMuted && settled) CONFIRMED_MS else STUCK_MS
            if (now - micStart >= need) suspect = Sign.Mic
        }
        if (suspect == null && r.camOn && !camGrew && !camFirst) {
            if (camStart < 0) camStart = now
            // Packets alone prove nothing for a camera: the server must also say, repeatedly, that it shows none.
            if (now - camStart >= STUCK_MS && r.cameraOffReads >= CAMERA_READS) suspect = Sign.Camera
        }
        if (suspect != null) {
            micStart = -1
            camStart = -1
            lastMic = -1
            lastCam = -1
            if (repairs >= MAX_REPAIRS) {
                if (gaveUp) return if (clear) Verdict.Clear else Verdict.None
                gaveUp = true
                noticeSign = suspect
                return Verdict.GiveUp
            }
            repairs++
            return Verdict.Repair
        }
        if (clear) return Verdict.Clear
        if (r.micOpen || r.camOn) {
            silentStart = -1
            return Verdict.None
        }
        // Nothing of ours is open: only a connection that never received anything, with others open, is doubted, once.
        if (everReceived || r.othersOpen == 0 || silentUsed) {
            silentStart = -1
            return Verdict.None
        }
        if (silentStart < 0) silentStart = now
        if (now - silentStart < STUCK_MS) return Verdict.None
        silentStart = -1
        silentUsed = true
        return Verdict.SilentRepair
    }

    /** The user rejoined by hand, or left: all starts over. */
    @Synchronized
    fun reset() {
        micStart = -1
        camStart = -1
        lastMic = -1
        lastCam = -1
        silentStart = -1
        everReceived = false
        repairs = 0
        gaveUp = false
        silentUsed = false
        noticeSign = null
        prevMic = false
        prevCam = false
    }

    companion object {
        const val STUCK_MS = 10_000L
        const val CONFIRMED_MS = 5_000L
        const val SETTLE_MS = 15_000L
        const val MAX_REPAIRS = 2
        const val CAMERA_READS = 2
    }
}

/**
 * Reads of the server's list that say "this person has no camera", for the camera rule. Only reads started after the camera
 * was turned on count, reads closer than [MIN_GAP_MS] count once (an event makes pairs 30 ms apart), a read that shows the
 * camera resets the count, and the app asks for a pair itself at most once every [POLL_EVERY_MS] while the camera is quiet.
 */
internal class CameraReads {
    var count = 0
        private set
    private var cameraOnAt = 0L
    private var lastCounted = Long.MIN_VALUE / 2
    private var lastPoll = Long.MIN_VALUE / 2

    /** The camera was turned on (or the connection is new): earlier reads do not count. */
    fun reset(now: Long) {
        count = 0
        cameraOnAt = now
        lastCounted = Long.MIN_VALUE / 2
    }

    /** A read started at [startedAt] said the camera is off ([off]) or shown. */
    fun record(startedAt: Long, off: Boolean) {
        if (!off) {
            count = 0
            return
        }
        if (startedAt < cameraOnAt) return
        if (startedAt - lastCounted < MIN_GAP_MS) return
        lastCounted = startedAt
        count++
    }

    /** True once per [POLL_EVERY_MS] when the pair of reads is still missing. */
    fun pollDue(now: Long): Boolean {
        if (count >= CAMERA_READS_NEEDED || now - lastPoll < POLL_EVERY_MS) return false
        lastPoll = now
        return true
    }

    companion object {
        const val MIN_GAP_MS = 3_000L
        const val POLL_EVERY_MS = 30_000L
        const val CAMERA_READS_NEEDED = StuckCallDetector.CAMERA_READS
    }
}
