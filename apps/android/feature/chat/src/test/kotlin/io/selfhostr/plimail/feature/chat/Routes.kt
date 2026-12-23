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

/**
 * Answers by method and path (the view models start several calls at once, so a queue would race), and
 * records what was asked. `"GET /api/contacts"` matches any query; an unknown route is a 500.
 */
class Routes(server: MockWebServer) {
    private val answers = mutableMapOf<String, ArrayDeque<Pair<Int, String>>>()
    val requests = CopyOnWriteArrayList<RecordedRequest>()

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val key = "${request.method} ${request.requestUrl!!.encodedPath}"
                val queue = synchronized(answers) { answers[key] }
                val (status, body) = synchronized(answers) { if (queue != null && queue.size > 1) queue.removeFirst() else queue?.firstOrNull() }
                    ?: (500 to """{"error":"no route $key"}""")
                return MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)
            }
        }
    }

    /** Several calls queue answers in order; the last one repeats. */
    fun on(route: String, status: Int, body: String) = synchronized(answers) {
        answers.getOrPut(route) { ArrayDeque() }.addLast(status to body)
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

/** Waits (real time, 5 s at most) until someone collects this flow: a `MutableSharedFlow` without replay drops what nobody listens to. */
suspend fun <T> kotlinx.coroutines.flow.MutableSharedFlow<T>.subscribed() {
    withContext(Dispatchers.Default) { withTimeout(5_000) { subscriptionCount.first { it > 0 } } }
}
