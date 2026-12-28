package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthQrLoginApproveRequest
import io.selfhostr.plimail.api.models.AuthQrPairExchange200Response
import io.selfhostr.plimail.api.models.QrDevicePlatform
import io.selfhostr.plimail.api.models.QrLoginRequest
import io.selfhostr.plimail.api.models.QrPairClaimBody
import io.selfhostr.plimail.api.models.QrPairExchangeBody
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.network.ServerUrl
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.inject.Inject
import kotlin.time.Duration
import kotlin.time.Duration.Companion.seconds
import kotlin.time.TimeMark
import kotlin.time.TimeSource

/**
 * What a Plimail QR code holds (specs/api/auth.md#qr-payloads): `<APP_URL>/qr#pair=<code>` (flow A, the browser
 * pairs this phone) or `<APP_URL>/qr#login=<id>` (flow B, this phone signs a browser in). [server] is `APP_URL`.
 */
sealed interface QrPayload {
    val server: ServerUrl

    /**
     * What the confirmation shows: `scheme://host[:port]`, the host in ASCII (an IDN as its `xn--` form, so a
     * lookalike cannot pass for the real name) and without the path, where `https://evil.example/mail.example.org`
     * would read as the real server.
     */
    val origin: String get() = server.url.let { u ->
        val port = if (u.port == okhttp3.HttpUrl.defaultPort(u.scheme)) "" else ":${u.port}"
        val host = if (':' in u.host) "[${u.host}]" else u.host
        "${u.scheme}://$host$port"
    }

    data class Pair(override val server: ServerUrl, val code: String) : QrPayload
    data class Login(override val server: ServerUrl, val id: String) : QrPayload

    companion object {
        /** 32 random bytes in base64url, the code of A and the id of B. */
        private val RANDOM = Regex("^[A-Za-z0-9_-]{43}$")

        /** Null for anything that is not a Plimail sign-in QR code. */
        fun parse(text: String): QrPayload? {
            val url = text.trim().toHttpUrlOrNull() ?: return null
            val fragment = url.encodedFragment ?: return null
            val segments = url.pathSegments
            if (segments.lastOrNull() != "qr") return null
            val key = fragment.substringBefore('=', "")
            val value = fragment.substringAfter('=', "")
            if (!RANDOM.matches(value)) return null
            val base = url.newBuilder().removePathSegment(segments.size - 1).fragment(null).query(null).build()
            val server = ServerUrl.parse(base.toString()) ?: return null
            return when (key) {
                "pair" -> Pair(server, value)
                "login" -> Login(server, value)
                else -> null
            }
        }
    }
}

/** RFC 7636 S256: a fresh verifier for each scan, its challenge sent, the verifier kept by the app. */
internal object Pkce {
    private val random = SecureRandom()
    private val encoder = Base64.getUrlEncoder().withoutPadding()

    fun verifier(): String = ByteArray(32).also(random::nextBytes).let(encoder::encodeToString)

    fun challenge(verifier: String): String =
        encoder.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
}

/** Why a QR step failed, sorted for the screen (one message each). */
enum class QrError {
    /** A: the code is unknown, expired, already used or was scanned twice; B: the request is gone. */
    Expired,

    /** A: refused on the computer. */
    Denied,

    /** B: approved or refused already, from this phone. */
    AlreadyDecided,

    /** B: the QR names another server than the one this phone is signed in to. */
    OtherServer,

    /** The account has no second factor while the server requires one. */
    MfaRequired,

    /** B: the lock PIN is missing or wrong (the screen asks again). */
    PinRequired,
    WrongPin,

    /** B: five wrong PINs cancelled the request, or any other `429`. */
    TooManyAttempts,

    /** The action needs a fresh sign-in with the password (`reauth_required`). */
    ReauthRequired,

    /** The session is locked (`423`) or the device token is no longer valid (`401`). */
    Locked,
    SignedOut,
    TooManyDevices,
    NotPlimail,
    Unreachable,

    /** A `403` without a code this app knows: the server refused the request itself (e.g. a version mismatch). */
    Refused,
    Server,
}

class QrException(val error: QrError, cause: Throwable? = null) : Exception(error.name, cause)

/**
 * A pairing code claimed by this phone: what [QrPairing.exchange] needs to wait for the computer. [expiresAt] is
 * when the pairing ends on the server (120 s after the claim), on the monotonic clock.
 */
data class QrClaim(
    val server: ServerUrl,
    val id: String,
    val verifier: String,
    val expiresInSeconds: Int,
    val expiresAt: TimeMark = TimeSource.Monotonic.markNow() + expiresInSeconds.seconds,
) {
    /** Never the verifier: a claim printed in a log or a crash report must not carry it. */
    override fun toString(): String = "QrClaim(server=$server, id=$id, verifier=<redacted>, expiresInSeconds=$expiresInSeconds)"
}

/** Where flow A stands after an exchange. */
sealed interface PairStep {
    /** Still waiting for the computer: call [QrPairing.exchange] again at once. */
    data object Waiting : PairStep
    data class SignedIn(val session: StoredSession) : PairStep
}

/**
 * Flow A, the phone not signed in (specs/api/auth.md#authqrpairclaim, #authqrpairexchange): claim the code of
 * the QR with a fresh S256 challenge, then long-poll the exchange until the computer approves, and keep the
 * device token as [DeviceSignIn] does.
 */
class QrPairing @Inject constructor(
    private val api: AuthApi,
    private val current: CurrentServer,
    private val sessions: SessionRepository,
) {
    suspend fun claim(payload: QrPayload.Pair, deviceName: String): QrClaim {
        current.set(payload.server, null)
        val verifier = Pkce.verifier()
        val body = try {
            call {
            api.authQrPairClaim(
                QrPairClaimBody(
                    code = payload.code,
                    codeChallenge = Pkce.challenge(verifier),
                    codeChallengeMethod = QrPairClaimBody.CodeChallengeMethod.S256,
                    deviceName = deviceName.take(100),
                    platform = QrDevicePlatform.ANDROID,
                ),
            ).bodyOrThrow()
            }
        } catch (e: Throwable) {
            // Not signed in (flow A): leave no server of a QR behind for the next calls of the app.
            current.clear()
            throw e
        }
        return QrClaim(payload.server, body.id, verifier, body.expiresIn)
    }

    /**
     * Long-polls until the computer decides or the pairing expires. A server (or a proxy) that answers
     * `claimed` at once is polled at most once per [minInterval], and nothing is sent after [QrClaim.expiresAt].
     */
    suspend fun await(
        claim: QrClaim,
        minInterval: Duration = 1.seconds,
        clock: TimeSource = TimeSource.Monotonic,
    ): StoredSession {
        while (true) {
            if (claim.expiresAt.hasPassedNow()) throw QrException(QrError.Expired)
            val started = clock.markNow()
            when (val step = exchange(claim)) {
                is PairStep.SignedIn -> return step.session
                PairStep.Waiting -> {
                    val left = minInterval - started.elapsedNow()
                    if (left.isPositive()) delay(left)
                }
            }
        }
    }

    /** One long-poll of [waitSeconds] at most (the read timeout of the client is 30 s). */
    suspend fun exchange(claim: QrClaim, waitSeconds: Int = 20): PairStep {
        val body = call { api.authQrPairExchange(QrPairExchangeBody(claim.id, claim.verifier, waitSeconds)).bodyOrThrow() }
        return when (body) {
            is AuthQrPairExchange200Response.AuthQrPairExchange200ResponseAnyOfValue -> PairStep.Waiting
            is AuthQrPairExchange200Response.QrPairCompletedValue -> {
                val done = body.value
                val session = StoredSession(
                    serverUrl = claim.server.toString(),
                    token = done.token,
                    deviceId = done.device.id,
                    username = done.user.username,
                    expiresAt = done.expiresAt,
                )
                sessions.signedIn(session)
                PairStep.SignedIn(session)
            }
        }
    }
}

/**
 * Flow B, the phone signed in (specs/api/auth.md#authqrloginscan, #authqrloginapprove, #authqrlogindeny): scan
 * binds the request to this device and says who asks; approve (with the lock PIN when the user has one) or deny.
 */
class QrApproval @Inject constructor(
    private val api: AuthApi,
    private val current: CurrentServer,
) {
    suspend fun scan(payload: QrPayload.Login): QrLoginRequest {
        val signedIn = current.url ?: throw QrException(QrError.SignedOut)
        if (!sameOrigin(signedIn, payload.server)) throw QrException(QrError.OtherServer)
        return call { api.authQrLoginScan(payload.id).bodyOrThrow() }
    }

    suspend fun approve(id: String, pin: String?) {
        call { api.authQrLoginApprove(id, AuthQrLoginApproveRequest(pin = pin?.takeIf { it.isNotEmpty() })).bodyOrThrow() }
    }

    suspend fun deny(id: String) {
        call { api.authQrLoginDeny(id).bodyOrThrow() }
    }

    private fun sameOrigin(a: ServerUrl, b: ServerUrl): Boolean =
        a.url.scheme == b.url.scheme && a.url.host == b.url.host && a.url.port == b.url.port
}

private suspend fun <T> call(block: suspend () -> T): T = try {
    block()
} catch (e: CancellationException) {
    throw e
} catch (e: ApiException) {
    throw QrException(classify(e), e)
} catch (e: kotlinx.serialization.SerializationException) {
    throw QrException(QrError.NotPlimail, e)
} catch (e: IOException) {
    throw QrException(QrError.Unreachable, e)
}

private fun classify(e: ApiException): QrError = when (e.status) {
    401 -> QrError.SignedOut
    403 -> when (e.payload?.code) {
        "denied" -> QrError.Denied
        "mfa_required" -> QrError.MfaRequired
        "pin_required" -> QrError.PinRequired
        "wrong_pin" -> QrError.WrongPin
        "reauth_required" -> QrError.ReauthRequired
        // A wrong verifier cannot come from this app; the fifth cancels the pairing anyway.
        "wrong_verifier" -> QrError.Server
        else -> QrError.Refused
    }
    404 -> if (e.payload == null) QrError.NotPlimail else QrError.Expired
    405 -> QrError.NotPlimail
    409 -> when (e.payload?.code) {
        "too_many_devices" -> QrError.TooManyDevices
        "already_decided" -> QrError.AlreadyDecided
        else -> QrError.Server
    }
    423 -> QrError.Locked
    429 -> QrError.TooManyAttempts
    else -> QrError.Server
}
