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
 *  3. The notice leaves when the packets of what it is about (the microphone or the camera, not the other one) grow again,
 *     when the user closes that, and on leaving. Receiving does NOT remove it: in this fault the others are still heard.
 *     Closing or opening something starts the count of repairs again: what follows is judged anew.
 *  4. After a repair the new connection settles before it is judged: its counters start from zero, and the short wait does
 *     not apply during its first [SETTLE_MS] (the server's list is late).
 *  5. A reading that comes late (the phone slept) starts every wait again ([restartWaits]).
 *
 * Never judged while joining, reconnecting, in a phone call, without network. After [MAX_REPAIRS] repairs by our own sending
 * in a row the verdict is [Verdict.GiveUp], once: the screen says the truth.
 */
internal class StuckCallDetector(private val clock: () -> Long) {
    /**
     * One reading. [eligible]: connected, engine up, network up, no phone call, no change in flight, not rejoining, and the
     * statistics of what is open were read. A reading that cannot tell is not eligible: it must not pass for something closed.
     */
    data class Reading(
        val eligible: Boolean,
        /** The microphone is open as the user has it (not muted, not deafened). */
        val micOpen: Boolean,
        /** Packets sent; zero too when the statistics list no outbound stream (an offer that was never answered). */
        val micSent: Long,
        /** The camera is on as the user has it. */
        val camOn: Boolean,
        val camSent: Long,
        /** Other people's microphones and cameras that should be arriving here: subscribed, not muted, a camera on screen. */
        val othersOpen: Int,
        /** Packets received on every remote track of this connection, whatever its kind. */
        val received: Long,
        /** The server's list says this person is muted. */
        val serverMuted: Boolean,
        /** How many reads of the server's list in a row, since the camera last sent, said this person has no camera. */
        val cameraOffReads: Int,
        /** The phone's screen is being shared: that is sending too, and a rejoin would end it. */
        val sharing: Boolean = false,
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
    private var silentStart = -1L

    /** What the repairs being counted, and the notice, are about: only its own recovery, or closing it, ends them. */
    private var blamed: Sign? = null

    /** The notice is about the camera (else the microphone). */
    val cameraBlamed: Boolean get() = blamed == Sign.Camera

    /** The notice was asked for and not taken back. */
    private var told = false

    /** What the user had open at the last reading that counted, kept through a rejoin: a difference is the user's doing. */
    private var micWas: Boolean? = null
    private var camWas: Boolean? = null

    /** The camera's packets grew at the last reading: what the server's list said before no longer counts. */
    var cameraSending = false
        private set

    /** The camera is on and its packets have not grown for [STUCK_MS]: the server's list is worth reading. */
    @Synchronized
    fun cameraQuiet(): Boolean = !gaveUp && camStart >= 0 && clock() - camStart >= STUCK_MS

    /** The number of the repair just asked for (1 or 2), for the log. */
    val attempt: Int get() = repairs

    /** A new connection was made (the join, a rejoin, a reconnection): its counters start from zero, and it settles first. */
    @Synchronized
    fun newConnection() {
        connectedAt = clock()
        restartWaits()
        everReceived = false
    }

    /** The time since the last reading says nothing (the phone slept, its timers were held back): every wait starts again. */
    @Synchronized
    fun restartWaits() {
        micStart = -1
        camStart = -1
        lastMic = -1
        lastCam = -1
        silentStart = -1
        cameraSending = false
    }

    @Synchronized
    fun check(r: Reading): Verdict {
        val now = clock()
        if (!r.eligible) {
            restartWaits()
            return Verdict.None
        }
        var recovered = false
        if (micWas.let { it != null && it != r.micOpen } || camWas.let { it != null && it != r.camOn }) {
            // The user closed or opened something: what follows is judged anew. The notice goes with what it was about.
            repairs = 0
            gaveUp = false
            if (blamed == Sign.Mic && !r.micOpen || blamed == Sign.Camera && !r.camOn) recovered = true
        }
        micWas = r.micOpen
        camWas = r.camOn
        if (r.received > 0) everReceived = true
        val micGrew = r.micOpen && lastMic >= 0 && r.micSent > lastMic
        val camGrew = r.camOn && lastCam >= 0 && r.camSent > lastCam
        lastMic = if (r.micOpen) r.micSent else -1
        lastCam = if (r.camOn) r.camSent else -1
        cameraSending = camGrew
        if (!r.micOpen) micStart = -1 else if (micGrew || micStart < 0) micStart = now
        if (!r.camOn) camStart = -1 else if (camGrew || camStart < 0) camStart = now
        if (blamed == Sign.Mic && micGrew || blamed == Sign.Camera && camGrew) {
            repairs = 0
            gaveUp = false
            recovered = true
        }
        val clear = recovered && told
        if (recovered) {
            blamed = null
            told = false
        }
        val quiet = if (clear) Verdict.Clear else Verdict.None
        if (r.micOpen || r.camOn) {
            silentStart = -1
            val need = if (r.serverMuted && now - connectedAt >= SETTLE_MS) CONFIRMED_MS else STUCK_MS
            val suspect = when {
                r.micOpen && now - micStart >= need -> Sign.Mic
                // Packets alone prove nothing for a camera: the server must also say, repeatedly, that it shows none.
                r.camOn && now - camStart >= STUCK_MS && r.cameraOffReads >= CAMERA_READS -> Sign.Camera
                else -> return quiet
            }
            restartWaits()
            if (repairs >= MAX_REPAIRS) {
                if (gaveUp) return quiet
                gaveUp = true
                told = true
                blamed = suspect
                return Verdict.GiveUp
            }
            repairs++
            blamed = suspect
            return Verdict.Repair
        }
        // Nothing of ours is open: only a connection that never received anything, with others open, is doubted, once.
        if (everReceived || r.othersOpen == 0 || r.sharing || silentUsed) {
            silentStart = -1
            return quiet
        }
        if (silentStart < 0) silentStart = now
        if (now - silentStart < STUCK_MS) return quiet
        silentStart = -1
        silentUsed = true
        return Verdict.SilentRepair
    }

    /** The user rejoined by hand, or left: all starts over. */
    @Synchronized
    fun reset() {
        restartWaits()
        everReceived = false
        repairs = 0
        gaveUp = false
        silentUsed = false
        blamed = null
        told = false
        micWas = null
        camWas = null
    }

    companion object {
        const val STUCK_MS = 10_000L
        const val CONFIRMED_MS = 5_000L
        const val SETTLE_MS = 15_000L
        const val MAX_REPAIRS = 2
        const val CAMERA_READS = 2

        /** Two readings further apart than this: the phone slept in between, and the time proves nothing. */
        const val LATE_MS = 4_000L
    }
}

/**
 * Reads of the server's list that say "this person has no camera", for the camera rule. Only reads started after the camera
 * was turned on count, reads closer than [MIN_GAP_MS] count once (an event makes pairs 30 ms apart), and a read that shows
 * the camera, a read that failed, or packets that leave again reset the count. While the camera is quiet the app asks itself:
 * a first read at most once every [POLL_EVERY_MS], and a second one [MIN_GAP_MS] later only if the first said "no camera".
 */
internal class CameraReads {
    var count = 0
        private set
    private var cameraOnAt = 0L
    private var lastCounted = Long.MIN_VALUE / 2
    private var lastPoll = Long.MIN_VALUE / 2

    /** The camera was turned on (or the connection is new): earlier reads do not count. */
    fun reset(now: Long) {
        cameraOnAt = now
        forget()
    }

    /** What was read no longer says anything: the camera sends, a read failed, the phone slept. */
    fun forget() {
        count = 0
        lastCounted = Long.MIN_VALUE / 2
    }

    /** A read started at [startedAt] said the camera is off ([off]) or shown. */
    fun record(startedAt: Long, off: Boolean) {
        if (!off) {
            forget()
            return
        }
        // The clock counts whole readings: one begun in the same second as the start of the camera may be older than it.
        if (startedAt <= cameraOnAt) return
        if (startedAt - lastCounted < MIN_GAP_MS) return
        lastCounted = startedAt
        count++
    }

    /** True when the app should read the list now; whatever becomes of that read, it is not asked again at once. */
    fun pollDue(now: Long): Boolean {
        if (count >= CAMERA_READS_NEEDED) return false
        if (if (count == 0) now - lastPoll < POLL_EVERY_MS else now - maxOf(lastCounted, lastPoll) < MIN_GAP_MS) return false
        lastPoll = now
        return true
    }

    companion object {
        const val MIN_GAP_MS = 3_000L
        const val POLL_EVERY_MS = 30_000L
        const val CAMERA_READS_NEEDED = StuckCallDetector.CAMERA_READS
    }
}
