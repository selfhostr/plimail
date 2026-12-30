package io.selfhostr.plimail.feature.chat

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/**
 * Answers by method and path (the view models start several calls at once, so a queue would race), and
 * records what was asked. `"GET /api/contacts"` matches any query; an unknown route is a 500.
 */
class Routes(server: MockWebServer) {
    private val answers = mutableMapOf<String, ArrayDeque<Triple<Int, String, Long>>>()
    val requests = CopyOnWriteArrayList<RecordedRequest>()

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val key = "${request.method} ${request.requestUrl!!.encodedPath}"
                val queue = synchronized(answers) { answers[key] }
                val (status, body, late) = synchronized(answers) { if (queue != null && queue.size > 1) queue.removeFirst() else queue?.firstOrNull() }
                    ?: Triple(500, """{"error":"no route $key"}""", 0L)
                // Status 0: the connection is cut without an answer.
                if (status == 0) return MockResponse().setSocketPolicy(okhttp3.mockwebserver.SocketPolicy.DISCONNECT_AFTER_REQUEST)
                return MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body).setHeadersDelay(late, TimeUnit.MILLISECONDS)
            }
        }
    }

    /** Several calls queue answers in order; the last one repeats. [lateMs]: how long the answer takes. */
    fun on(route: String, status: Int, body: String, lateMs: Long = 0) = synchronized(answers) {
        answers.getOrPut(route) { ArrayDeque() }.addLast(Triple(status, body, lateMs))
    }

    fun reset(route: String) = synchronized(answers) { answers.remove(route) }

    fun calls(route: String): List<RecordedRequest> =
        requests.filter { "${it.method} ${it.requestUrl!!.encodedPath}" == route }
}

/** Waits (real time, 5 s at most) for a state the calls on the MockWebServer threads lead to. */
suspend fun <T> StateFlow<T>.until(predicate: (T) -> Boolean): T =
    withContext(Dispatchers.Default) { withTimeout(5_000) { first(predicate) } }

/** Waits (real time, 5 s at most) for [count] calls of [route]: a request the view model sends after its last state change. */
suspend fun Routes.awaitCalls(route: String, count: Int = 1): List<RecordedRequest> = withContext(Dispatchers.Default) {
    withTimeout(5_000) {
        while (calls(route).size < count) delay(20)
        calls(route)
    }
}

/** Waits (real time, 5 s at most) until this route has had no new call for [quietMs], and gives how many it had. */
suspend fun Routes.settledCalls(route: String, quietMs: Long = 300): Int = withContext(Dispatchers.Default) {
    withTimeout(5_000) {
        var seen = calls(route).size
        while (true) {
            delay(quietMs)
            val now = calls(route).size
            if (now == seen) break
            seen = now
        }
        seen
    }
}

/** Waits (real time, 5 s at most) until someone collects this flow: a `MutableSharedFlow` without replay drops what nobody listens to. */
suspend fun <T> kotlinx.coroutines.flow.MutableSharedFlow<T>.subscribed() {
    withContext(Dispatchers.Default) { withTimeout(5_000) { subscriptionCount.first { it > 0 } } }
}
