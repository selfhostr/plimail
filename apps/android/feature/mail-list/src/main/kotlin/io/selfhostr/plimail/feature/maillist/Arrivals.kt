package io.selfhostr.plimail.feature.maillist

/**
 * What came in above the rows the list already knew, for one mailbox (one tracker per mailbox shown). A list that is
 * read again puts the new mails above the old first row; the list keeps its first row where it is, so they would sit
 * above the top, unseen. Rows that were known once stay known (an undone archive is not an arrival).
 */
internal class Arrivals {
    private val known = HashSet<String>()

    /** The number of rows above the first row already known, among [ids] (newest first). The first reading is nothing. */
    fun observe(ids: List<String>): Int {
        val first = known.isEmpty()
        val above = if (first) 0 else ids.indexOfFirst { it in known }.let { at -> if (at < 0) 0 else ids.subList(0, at).count { it !in known } }
        known.addAll(ids)
        return above
    }
}

/** What to do with [arrived] new rows at the top: stay at the top showing them, or say there are new ones. */
internal enum class ArrivalAction { None, ScrollToTop, Announce }

internal fun arrivalAction(arrived: Int, atTop: Boolean): ArrivalAction = when {
    arrived <= 0 -> ArrivalAction.None
    atTop -> ArrivalAction.ScrollToTop
    else -> ArrivalAction.Announce
}
