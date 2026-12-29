package io.selfhostr.plimail.core.network

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

/**
 * What is deleted in one place to be made in another is in neither meanwhile: from the delete to the end of the creation, the
 * work goes on when its screen is left. Nothing else does. It is the account's that asked for it: [forget] stops it at a
 * sign-out, before another one can sign in.
 */
@Singleton
class UnfinishedMoves(private val scope: CoroutineScope) {
    // The screens' own thread: what they share with the work is only touched there.
    @Inject
    constructor() : this(CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate))

    /** Runs [work] to its end. [left] gets how it ended (null: well) when the caller is no longer there to see it. */
    suspend fun <T> toTheEnd(left: (Exception?) -> Unit, work: suspend () -> T): T {
        val running = scope.async {
            try {
                Result.success(work())
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Result.failure(e)
            }
        }
        val ended = try {
            running.await()
        } catch (e: CancellationException) {
            scope.launch { left(running.await().exceptionOrNull() as Exception?) }
            throw e
        }
        return ended.getOrThrow()
    }

    /** The person left: nothing more is sent, and nobody is told. */
    fun forget() = scope.coroutineContext.cancelChildren()
}
