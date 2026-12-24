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

    /**
     * A new newest message brings the thread down to it when the bottom is in view, or when it is the user's own. Never
     * while a jump to an old message is under way or while the thread shows a page around one (not the newest page: the
     * "newest" of it is only the last of that page, and following it competes with the jump).
     */
    fun followsMessage(detached: Boolean, jumping: Boolean, firstVisibleIndex: Int, mine: Boolean): Boolean =
        !detached && !jumping && (firstVisibleIndex <= 1 || mine)

    /**
     * Whether the reader was at the end of the thread when [count] new messages were added at the bottom. The first visible
     * index is read before the new rows are laid out: after, it has moved by [count] and says nothing of the reader.
     */
    fun wasAtEnd(firstVisibleIndexBefore: Int): Boolean = firstVisibleIndexBefore <= 1

    /** Older and newer pages wait until the jump has landed: the list is not where the reader is yet. */
    fun mayLoadMore(jumping: Boolean): Boolean = !jumping

    /**
     * How far to lift an original that [ChatThreadScreen] has just scrolled to (its start edge on the bottom of the
     * viewport, or further up when the page has nothing older to scroll past): a third of the viewport, but never so far
     * that the original leaves the top. Positive, in pixels, toward newer messages. [offset] and [size] are the item's
     * own, from the bottom edge of the reversed list.
     */
    fun liftOriginal(offset: Int, size: Int, viewport: Int): Float =
        minOf(viewport / 3f, maxOf(0, viewport - (offset + size)).toFloat())
}
