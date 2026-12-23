package io.selfhostr.plimail.feature.settings

import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import javax.inject.Inject
import javax.inject.Singleton

/**
 * The accounts may have changed on the server without the screen that asked for it learning so: it was left with a
 * request under way. Who shows the accounts reads them again.
 */
@Singleton
class AccountsChanged @Inject constructor() {
    private val _events = MutableSharedFlow<Unit>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val events: SharedFlow<Unit> = _events.asSharedFlow()

    fun tell() {
        _events.tryEmit(Unit)
    }
}
