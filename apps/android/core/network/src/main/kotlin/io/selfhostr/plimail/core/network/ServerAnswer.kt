package io.selfhostr.plimail.core.network

import kotlinx.serialization.SerializationException
import okhttp3.Response
import java.io.IOException

/*
 * « The server answers » means a JSON answer of our API, in the expected shape, on a valid certificate
 * (specs/mobile-offline.md). Anything else is « no server »: a time-out, a 5xx, and above all the sign-in page
 * of an airport Wi-Fi (a redirect, a 200 or a 401 in HTML, a wrong certificate). No server never signs out,
 * never erases, never opens the app and never counts as a refused PIN. The one place that tells them apart.
 */

/**
 * What a call of a generated API ended with (`bodyOrThrow`) says that our server did not answer: the phone goes
 * on with what it kept. False for a refusal in the API's own JSON, which the caller must follow. A call that did
 * not throw was answered: its body had the expected shape.
 */
fun Throwable.meansNoServer(): Boolean = when (this) {
    is ApiException -> status >= 500 || payload == null || payload.error.isBlank()
    // No network, a time-out, a wrong certificate, a refused redirect; a 2xx that is not the expected JSON.
    is IOException, is SerializationException -> true
    else -> false
}

/**
 * The session is refused: of a `401`, only the API's own body says so, with the words it has for nothing else (`Not
 * authenticated`, most often with `code: invalid_token`). A wrong PIN or code is another `401`, of what was typed. One in
 * HTML, or from a proxy on the way, says nothing, whatever its headers: a sign-out erases the mail kept here.
 */
val ErrorPayload?.isInvalidToken: Boolean get() = this != null && (code == "invalid_token" || error == "Not authenticated")

/**
 * A file our server sent (an attachment, whole or a range of it): these are not JSON, but always carry their
 * `Content-Disposition` (specs/api/mail-read.md). A page put in front of it does not, and must never be kept as the
 * file. Not to be judged by the type: an attachment may well be HTML.
 */
val Response.isServerFile: Boolean get() = (code == 200 || code == 206) && header("Content-Disposition") != null
