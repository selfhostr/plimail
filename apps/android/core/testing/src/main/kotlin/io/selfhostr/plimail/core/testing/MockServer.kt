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
    val retrofit: Retrofit = PlimailHttp.retrofit(PlimailHttp.client(current))

    inline fun <reified T> api(): T = retrofit.create(T::class.java)

    fun enqueueJson(status: Int, body: String) {
        server.enqueue(MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body))
    }

    override fun close() = server.shutdown()
}
