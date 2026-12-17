package io.selfhostr.plimail.core.testing

import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.ServerUrl
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import retrofit2.Retrofit

/**
 * A MockWebServer wired the way the app is: the generated APIs built on [retrofit] call it through the same
 * interceptors as production. `MockServer().use { it.enqueueJson(200, "{...}") ... }`.
 */
class MockServer(token: String? = null) : AutoCloseable {
    val server = MockWebServer().apply { start() }
    val current = CurrentServer().apply { set(ServerUrl.parse(server.url("/").toString())!!, token) }
    private val client = PlimailHttp.client(current)
    val retrofit: Retrofit = PlimailHttp.retrofit(client)

    inline fun <reified T> api(): T = retrofit.create(T::class.java)

    fun enqueueJson(status: Int, body: String) {
        server.enqueue(MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body))
    }

    /**
     * Shuts the server, then waits for the client's in-flight calls to finish their callbacks. A view model's last
     * reload is often still running when a test ends; its callback resumes the coroutine on OkHttp's thread, which
     * reads `Dispatchers.Main`, while the test thread resets it ("Dispatchers.Main is used concurrently with setting
     * it"). Closing the mock before the Main rule resets is only safe once nothing can read Main any more.
     */
    override fun close() {
        server.shutdown()
        client.dispatcher.cancelAll()
        // A callback may start the next call (a reload after a save): idle has to hold for a few polls in a row.
        val deadline = System.currentTimeMillis() + 5_000
        var idle = 0
        while (idle < 5 && System.currentTimeMillis() < deadline) {
            if (client.dispatcher.runningCallsCount() + client.dispatcher.queuedCallsCount() == 0) idle++ else idle = 0
            Thread.sleep(10)
        }
        check(idle >= 5) { "calls still running after the mock server closed" }
    }
}
