package io.selfhostr.plimail.feature.rooms

/**
 * Decides when a remote picture (a camera, a shared screen) is frozen by the media stack and must be subscribed again.
 *
 * Seen in libwebrtc: a renegotiation recreates the receive stream of someone's video, a packet arriving at that instant
 * detaches the video output, and nothing attaches it again: packets keep coming, no frame reaches the view, until the
 * track is subscribed again. The decision reads, once a second per picture, what is shown here and what the network brings:
 *
 *  - not watched (not subscribed, muted by its sender, not on screen): nothing, and the wait starts over;
 *  - a frame reached the view: all is well, the count of tries starts over;
 *  - the reading comes late (the phone slept) or another view shows the picture (its count is lower): the wait starts over;
 *  - no frame for [STALL_MS] and little or nothing received over that time: a bad network, a track adaptive stream paused,
 *    or a still shared screen that sends almost nothing. Never acted on, never looped on;
 *  - no frame for [STALL_MS] while at least [MIN_PACKETS] arrived: it arrives and is not shown. Subscribe again, at most
 *    [MAX_TRIES] times in a row with waits that grow ([STALL_MS] times the number of the try plus one), until a frame comes.
 *
 * Frames are counted where the view takes them, not decoded: with the output detached the decoder goes on counting.
 */
internal class VideoWatchdog(private val clock: () -> Long) {
    /** What one reading of one picture says. [rendered] and [packets] only grow (a new view or track restarts them). */
    data class Sample(val watched: Boolean, val rendered: Long, val packets: Long)

    sealed interface Action {
        data object None : Action
        data class Resubscribe(val attempt: Int) : Action
    }

    private class State(var rendered: Long = -1, var stallSince: Long = -1, var packetsAtStall: Long = 0, var tries: Int = 0, var notBefore: Long = 0, var readAt: Long = -1)

    private val states = mutableMapOf<String, State>()

    @Synchronized
    fun check(key: String, s: Sample): Action {
        val now = clock()
        val st = states.getOrPut(key) { State() }
        if (!s.watched) {
            st.stallSince = -1
            st.rendered = -1
            return Action.None
        }
        val late = st.readAt >= 0 && now - st.readAt > LATE_MS
        st.readAt = now
        if (st.rendered < 0 || late || s.rendered != st.rendered) {
            // The first reading of a watched picture (or of its new view, or after a sleep), or a frame arrived.
            val framed = st.rendered >= 0 && s.rendered > st.rendered
            st.rendered = s.rendered
            st.stallSince = now
            st.packetsAtStall = s.packets
            if (framed) {
                st.tries = 0
                st.notBefore = 0
            }
            return Action.None
        }
        // A counter that went back (a new track) starts the window again.
        if (s.packets < st.packetsAtStall) st.packetsAtStall = s.packets
        if (now - st.stallSince < STALL_MS || now < st.notBefore) return Action.None
        val arrived = s.packets - st.packetsAtStall
        st.stallSince = now
        st.packetsAtStall = s.packets
        if (arrived < MIN_PACKETS || st.tries >= MAX_TRIES) return Action.None
        st.tries++
        st.notBefore = now + STALL_MS * (st.tries + 1)
        return Action.Resubscribe(st.tries)
    }

    /** Forgets the pictures that are no longer asked about. */
    @Synchronized
    fun retain(keys: Set<String>) {
        states.keys.retainAll(keys)
    }

    companion object {
        const val STALL_MS = 3_000L
        const val LATE_MS = 4_000L
        const val MIN_PACKETS = 30L
        const val MAX_TRIES = 3
    }
}
