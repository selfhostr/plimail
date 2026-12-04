package io.selfhostr.plimail.core.push

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/** The relay answered something else than a registration. */
class PushRelayException(val status: Int) : Exception("Push relay: HTTP $status")

/** `{endpoint, token}`: the Web Push endpoint the instance posts to, and its token on the relay. */
@Serializable
data class RelayRegistration(val endpoint: String, val token: String)

@Serializable
private data class RegisterBody(val platform: String, val deviceToken: String, val applicationServerKey: String)

@Serializable
private data class UnregisterBody(val deviceToken: String)

/**
 * The push relay (`apps/push-relay`), outside the instance's contract: a plain OkHttp client, without the
 * instance's interceptors (no bearer token ever goes to the relay). The FCM token goes only here.
 */
class PushRelayClient(private val http: OkHttpClient = defaultClient()) {
    private val json = Json { ignoreUnknownKeys = true }
    private val jsonType = "application/json".toMediaType()

    /** `POST <relay>/register`. */
    suspend fun register(relayUrl: String, deviceToken: String, applicationServerKey: String): RelayRegistration =
        withContext(Dispatchers.IO) {
            val body = json.encodeToString(RegisterBody.serializer(), RegisterBody("fcm", deviceToken, applicationServerKey))
            val request = Request.Builder().url(relayUrl.toHttpUrl().newBuilder().addPathSegment("register").build()).post(body.toRequestBody(jsonType)).build()
            http.newCall(request).execute().use { res ->
                if (!res.isSuccessful) throw PushRelayException(res.code)
                try {
                    json.decodeFromString(RelayRegistration.serializer(), res.body?.string().orEmpty())
                } catch (e: IllegalArgumentException) {
                    throw PushRelayException(res.code)
                }
            }
        }

    /** `DELETE <relay>/register/:token`; only the device token proves it is ours. Gone already (404) is done. */
    suspend fun unregister(relayUrl: String, relayToken: String, deviceToken: String): Unit = withContext(Dispatchers.IO) {
        val body = json.encodeToString(UnregisterBody.serializer(), UnregisterBody(deviceToken))
        val url = relayUrl.toHttpUrl().newBuilder().addPathSegment("register").addPathSegment(relayToken).build()
        val request = Request.Builder().url(url).delete(body.toRequestBody(jsonType)).build()
        http.newCall(request).execute().use { res ->
            if (!res.isSuccessful && res.code != 404) throw PushRelayException(res.code)
        }
    }

    private companion object {
        fun defaultClient() = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .build()
    }
}
