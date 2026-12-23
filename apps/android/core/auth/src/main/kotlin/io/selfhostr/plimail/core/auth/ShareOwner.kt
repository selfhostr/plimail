package io.selfhostr.plimail.core.auth

/** Whose shares from other apps these are: an account of a server. The same person signing in again finds them. */
val StoredSession.shareOwner: String get() = "$serverUrl|$username"

/** The owner signed in now, null when nobody is (or it cannot be read). */
val AuthState.shareOwner: String? get() = (this as? AuthState.SignedIn)?.session?.shareOwner
