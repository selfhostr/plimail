package io.selfhostr.plimail.core.auth

/** Persists the [StoredSession]. The Android one encrypts it with a Keystore key; tests use [InMemorySessionStore]. */
interface SessionStore {
    /** Null when signed out; throws [SessionUnavailableException] when it is stored but cannot be read now. */
    fun read(): StoredSession?
    fun write(session: StoredSession)
    fun clear()
}

class InMemorySessionStore(private var session: StoredSession? = null) : SessionStore {
    override fun read(): StoredSession? = session
    override fun write(session: StoredSession) {
        this.session = session
    }
    override fun clear() {
        session = null
    }
}
