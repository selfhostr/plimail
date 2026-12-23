package io.selfhostr.plimail.feature.rooms

/**
 * Tells a call that says "connected" but carries no media from one that is merely quiet.
 *
 * Seen once on the emulator: an SDP answer lost after the join leaves the negotiation stuck. The phone says connected with
 * the microphone open, the server says the person is muted, the others' cameras never show. The publication exists, so the
 * microphone check cannot see it; the packets can. The signs, over [STUCK_MS]:
 *
 *  - the microphone is open, published and not muted, and the packets it sent stay where they were. A silent microphone is
 *    no sign: the codec's discontinuous transmission still sends a packet every few hundred ms, so the count grows;
 *  - or, when the own microphone proves nothing (closed, or no packet either), nothing at all arrived on the remote
 *    microphones that are subscribed and not muted. Cameras and screens are left out: a still screen sends nothing.
 *
 * What the server says (muted while the phone says open) is a confirmation and shortens the wait to [CONFIRMED_MS].
 * Never judged while joining, reconnecting, in a phone call, without network. After [MAX_REPAIRS] repairs in a row the verdict
 * is [Verdict.GiveUp], once: the screen says the truth. A healthy sign starts the count over.
 */
internal class StuckCallDetector(private val clock: () -> Long) {
    /** One reading. [eligible]: connected, engine up, network up, no phone call, no change in flight, not rejoining. */
    data class Reading(
        val eligible: Boolean,
        /** The phone says the microphone is open (not muted, not deafened) and the engine has it published. */
        val micOpen: Boolean,
        val micSent: Long,
        /** Remote microphones subscribed and not muted by their sender, and the packets received on them. */
        val remoteTracks: Int,
        val remoteReceived: Long,
        /** The server's list says this person is muted. */
        val serverMuted: Boolean,
    )

    enum class Verdict { None, Repair, GiveUp }

    private var windowStart = -1L
    private var lastSent = -1L
    private var lastReceived = -1L
    private var repairs = 0
    private var gaveUp = false

    /** The number of the repair just asked for (1 or 2), for the log. */
    val attempt: Int get() = repairs

    @Synchronized
    fun check(r: Reading): Verdict {
        val now = clock()
        if (!r.eligible) {
            windowStart = -1
            lastSent = -1
            lastReceived = -1
            return Verdict.None
        }
        val sentGrew = lastSent >= 0 && r.micSent > lastSent
        val receivedGrew = lastReceived >= 0 && r.remoteReceived > lastReceived
        val firstReading = lastSent < 0
        lastSent = r.micSent
        lastReceived = r.remoteReceived
        val ownProof = r.micOpen && sentGrew
        // Remote packets prove the whole call only when the own microphone has nothing to prove (it is closed).
        val remoteProof = !r.micOpen && r.remoteTracks > 0 && receivedGrew
        if (ownProof || remoteProof) {
            windowStart = now
            repairs = 0
            gaveUp = false
            return Verdict.None
        }
        val ownSuspect = r.micOpen
        val remoteSuspect = !r.micOpen && r.remoteTracks > 0
        // With the own microphone sending, a silent remote side is theirs to mend, not ours.
        if (!ownSuspect && !remoteSuspect || firstReading) {
            windowStart = now
            return Verdict.None
        }
        if (windowStart < 0) windowStart = now
        val need = if (ownSuspect && r.serverMuted) CONFIRMED_MS else STUCK_MS
        if (now - windowStart < need) return Verdict.None
        windowStart = -1
        lastSent = -1
        lastReceived = -1
        if (repairs >= MAX_REPAIRS) {
            if (gaveUp) return Verdict.None
            gaveUp = true
            return Verdict.GiveUp
        }
        repairs++
        return Verdict.Repair
    }

    /** The user rejoined by hand: all starts over. */
    @Synchronized
    fun reset() {
        windowStart = -1
        lastSent = -1
        lastReceived = -1
        repairs = 0
        gaveUp = false
    }

    companion object {
        const val STUCK_MS = 10_000L
        const val CONFIRMED_MS = 5_000L
        const val MAX_REPAIRS = 2
    }
}
