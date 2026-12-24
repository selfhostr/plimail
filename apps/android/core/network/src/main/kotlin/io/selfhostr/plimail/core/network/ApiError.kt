package io.selfhostr.plimail.core.network

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import retrofit2.Response

/**
 * The `{ "error": string, "code"?: string }` body every route answers on a 4xx or 5xx. [signedOut] is set by
 * the 5th wrong PIN of `auth.unlock` (specs/api/auth.md#authunlock): the server signed the device out;
 * [attemptsLeft] comes with the ones before.
 */
@Serializable
data class ErrorPayload(val error: String = "", val code: String? = null, val signedOut: Boolean? = null, val attemptsLeft: Int? = null)

/** A non-2xx answer of the API, with its status and the parsed error body when there is one. */
class ApiException(val status: Int, val payload: ErrorPayload?) :
    Exception("HTTP $status${payload?.error?.let { ": $it" } ?: ""}")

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
