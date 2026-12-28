package io.selfhostr.plimail.core.network

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import retrofit2.Response

/**
 * The `{ "error": string, "code"?: string }` body every route answers on a 4xx or 5xx. [signedOut] is set by
 * the 5th wrong PIN of `auth.unlock` (specs/api/auth.md#authunlock): the server signed the device out;
 * [attemptsLeft] comes with the ones before. [id]: what an earlier try made, with the code `create_changed`
 * (specs/api/calendar.md#create-keys).
 */
@Serializable
data class ErrorPayload(
    val error: String = "",
    val code: String? = null,
    val signedOut: Boolean? = null,
    val attemptsLeft: Int? = null,
    val id: String? = null,
)

/** A non-2xx answer of the API, with its status and the parsed error body when there is one. */
class ApiException(val status: Int, val payload: ErrorPayload?) :
    Exception("HTTP $status${payload?.error?.let { ": $it" } ?: ""}")

internal const val SERVER_BUSY = "server_busy"

/** A `503` that says a function is off on this server (sending, calendar writes, push), not that the server is busy. */
val ApiException.isSwitchedOff: Boolean get() = status == 503 && payload?.code != SERVER_BUSY

/** The server is still at the same thing for an earlier request: nothing was done for this one. */
val Throwable.isBusy: Boolean get() = this is ApiException && status == 409 && payload?.code == "busy"

/** [ErrorPayload] of an error body, null when it is not the API's JSON. */
internal fun errorPayload(body: String): ErrorPayload? = runCatching { errorJson.decodeFromString<ErrorPayload>(body) }.getOrNull()

private val errorJson = Json { ignoreUnknownKeys = true }

/** The body of a 2xx answer, or [ApiException] with the error body. */
fun <T> Response<T>.bodyOrThrow(): T {
    if (isSuccessful) {
        @Suppress("UNCHECKED_CAST")
        return body() ?: (Unit as T)
    }
    val payload = runCatching { errorBody()?.string()?.let(::errorPayload) }.getOrNull()
    throw ApiException(code(), payload)
}
