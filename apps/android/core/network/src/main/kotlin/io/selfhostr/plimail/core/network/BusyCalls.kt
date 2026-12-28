package io.selfhostr.plimail.core.network

import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import okio.Timeout
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * The calls of the generated client. A read the server answers `503 server_busy` (the user's slow requests hold every
 * place) is sent again after its `Retry-After`, [retries] times: screens then load a little later instead of failing. A
 * write is left to its screen, part of it may be done. Another `503` (sending or calendar writes switched off) is passed
 * on at once.
 *
 * The wait is between two calls, not inside one: OkHttp runs at most five calls at a time to a server, and one that
 * waits in an interceptor keeps its place, so five waiting reads would hold back a write that has nothing to do with them.
 */
class BusyCallFactory(
    private val calls: Call.Factory,
    private val retries: Int = 2,
    private val timer: ScheduledExecutorService = sharedTimer,
) : Call.Factory {
    override fun newCall(request: Request): Call =
        if (request.method == "GET") BusyCall(request) else calls.newCall(request)

    private inner class BusyCall(private val request: Request) : Call {
        private val lock = Any()
        private var current: Call = calls.newCall(request)
        private var waiting: ScheduledFuture<*>? = null
        private var whenCanceled: (() -> Unit)? = null
        private var canceled = false
        private var executed = false

        override fun request(): Request = request
        override fun timeout(): Timeout = synchronized(lock) { current.timeout() }
        override fun isExecuted(): Boolean = synchronized(lock) { executed }
        override fun isCanceled(): Boolean = synchronized(lock) { canceled }
        override fun clone(): Call = newCall(request)

        override fun cancel() {
            val (call, end) = synchronized(lock) {
                canceled = true
                (lock as Object).notifyAll()
                // The timer had not fired: nobody else will answer.
                val end = whenCanceled.takeIf { waiting?.cancel(false) == true }
                whenCanceled = null
                current to end
            }
            call.cancel()
            end?.invoke()
        }

        override fun execute(): Response {
            var call = begin()
            var left = retries
            while (true) {
                val response = call.execute()
                val wait = if (left-- > 0) response.busyMillis() else null
                if (wait == null) return response
                response.close()
                synchronized(lock) {
                    val until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(wait)
                    while (!canceled) {
                        val rest = TimeUnit.NANOSECONDS.toMillis(until - System.nanoTime())
                        if (rest <= 0) break
                        (lock as Object).wait(rest)
                    }
                }
                call = again() ?: throw IOException("Canceled")
            }
        }

        override fun enqueue(responseCallback: Callback) = send(begin(), responseCallback, retries)

        private fun send(call: Call, callback: Callback, left: Int) {
            call.enqueue(object : Callback {
                override fun onFailure(call: Call, e: IOException) = callback.onFailure(this@BusyCall, e)

                override fun onResponse(call: Call, response: Response) {
                    val wait = if (left > 0) response.busyMillis() else null
                    if (wait == null) return callback.onResponse(this@BusyCall, response)
                    // Closed, and this returned: the place of the call is free while it waits.
                    response.close()
                    val gone = { callback.onFailure(this@BusyCall, IOException("Canceled")) }
                    val planned = synchronized(lock) {
                        if (!canceled) {
                            whenCanceled = gone
                            waiting = timer.schedule({
                                val next = again()
                                if (next == null) gone() else send(next, callback, left - 1)
                            }, wait, TimeUnit.MILLISECONDS)
                        }
                        !canceled
                    }
                    if (!planned) gone()
                }
            })
        }

        private fun begin(): Call = synchronized(lock) {
            check(!executed) { "Already Executed" }
            executed = true
            current
        }

        /** The next call, or null once canceled. */
        private fun again(): Call? = synchronized(lock) {
            whenCanceled = null
            waiting = null
            if (canceled) null else calls.newCall(request).also { current = it }
        }
    }

    private fun Response.busyMillis(): Long? {
        if (code != 503) return null
        val busy = runCatching { peekBody(4096).string().contains("\"$SERVER_BUSY\"") }.getOrDefault(false)
        if (!busy) return null
        return TimeUnit.SECONDS.toMillis(header("Retry-After")?.toLongOrNull()?.coerceIn(1, 15) ?: 5)
    }

    private companion object {
        /** It only starts calls, which run on OkHttp's own threads. */
        val sharedTimer: ScheduledExecutorService by lazy {
            Executors.newSingleThreadScheduledExecutor { Thread(it, "plimail-busy-retry").apply { isDaemon = true } }
        }
    }
}
