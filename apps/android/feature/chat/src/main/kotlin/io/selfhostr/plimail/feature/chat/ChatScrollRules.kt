package io.selfhostr.plimail.feature.chat

/** Where the lists of the chat scroll when something arrives or opens (both are drawn bottom-up: index 0 is the newest). */
internal object ChatScrollRules {
    /** Within this many rows of the bottom counts as being at the bottom (a day header may sit between). */
    const val NEAR_BOTTOM = 3

    /**
     * A new newest post (or a post bumped to the newest place) is followed when the reader was at the bottom; one reading
     * higher up is not moved, and the round arrow tells them. [firstVisibleIndex] is read before the new row is laid out.
     */
    fun followsNewest(previousNewest: String?, newest: String?, firstVisibleIndex: Int): Boolean =
        previousNewest != null && newest != null && previousNewest != newest && firstVisibleIndex <= NEAR_BOTTOM

    /**
     * After the post header is brought to the bottom edge, how far the content goes (positive: down) so that the post's
     * start is at the top of the view: its replies are below. For a short post that is up, for a long one down.
     */
    fun postStartDelta(headerSize: Int, viewport: Int): Float = (headerSize - viewport).toFloat()
}
