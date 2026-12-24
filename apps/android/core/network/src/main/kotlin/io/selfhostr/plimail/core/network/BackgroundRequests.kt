package io.selfhostr.plimail.core.network

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import okhttp3.Interceptor
import okhttp3.Response
import javax.inject.Inject
import javax.inject.Qualifier
import javax.inject.Singleton

/** The client (and the API on it) of what the app downloads by itself: it never makes the user wait ([UserRequests]). */
@Qualifier
@Retention(AnnotationRetention.BINARY)
annotation class Background

/**
 * The requests made for the user, counted while they wait for an answer. What the app downloads by itself goes through
 * [whileQuiet]: it waits for them, and gives way when one starts.
 */
@Singleton
class UserRequests @Inject constructor() : Interceptor {
    private val waiting = MutableStateFlow(0)

    override fun intercept(chain: Interceptor.Chain): Response {
        waiting.update { it + 1 }
        try {
            return chain.proceed(chain.request())
        } finally {
            waiting.update { it - 1 }
        }
    }

    /** The user waits for [block], beyond the start of the answers (a file being downloaded). */
    suspend fun <T> during(block: suspend () -> T): T {
        waiting.update { it + 1 }
        try {
            return block()
        } finally {
            waiting.update { it - 1 }
        }
    }

    /** Runs [block] once no request of the user waits; null when one started meanwhile ([block] was cancelled). */
    suspend fun <T : Any> whileQuiet(block: suspend () -> T): T? {
        waiting.first { it == 0 }
        return coroutineScope {
            val work = async { block() }
            val watch = launch {
                waiting.first { it > 0 }
                work.cancel()
            }
            try {
                work.await()
            } catch (e: CancellationException) {
                currentCoroutineContext().ensureActive()
                null
            } finally {
                watch.cancel()
            }
        }
    }
}
