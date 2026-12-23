package io.selfhostr.plimail

/**
 * Whether a waiting `mailto:` link can open the composer now: the app is signed in, not locked, and no draft is
 * open (a draft being written is never replaced; the link waits until it closes).
 */
internal fun canDeliverMailto(signedIn: Boolean, locked: Boolean, composerOpen: Boolean): Boolean =
    signedIn && !locked && !composerOpen
