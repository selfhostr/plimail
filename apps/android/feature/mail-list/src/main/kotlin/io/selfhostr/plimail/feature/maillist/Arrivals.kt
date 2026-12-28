package io.selfhostr.plimail.feature.maillist

/**
 * What came in above the rows a mailbox's list already knew. A list read again puts the new mails above the old first
 * row; the list keeps its first row where it is, so they would sit above the top, unseen. Rows that were known once
 * stay known (an undone archive is not an arrival). The tracker of a mailbox lives in the view model, so a screen left
 * and restored, or a rotation, does not forget what it saw.
 */
internal class Arrivals {
    private val known = HashSet<String>()

    /** What [ids] (newest first) add above the first known row. The first reading is nothing. */
    fun observe(ids: List<String>): Arrived {
        if (ids.isEmpty()) return Arrived.None
        val first = known.isEmpty()
        val at = ids.indexOfFirst { it in known }
        val arrived = when {
            first -> Arrived.None
            // None of these rows was seen: a whole page or more came in, and how many is not known.
            at < 0 -> Arrived(ids.size, more = true)
            else -> Arrived(ids.subList(0, at).count { it !in known }, more = false)
        }
        known.addAll(ids)
        return arrived
    }
}

/** New mails not seen yet: [count], or [count] and more when the page read was entirely new. */
internal data class Arrived(val count: Int = 0, val more: Boolean = false) {
    operator fun plus(other: Arrived) = Arrived(count + other.count, more || other.more)

    companion object {
        val None = Arrived()
    }
}
