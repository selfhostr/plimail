package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.DeviceLoginResponse
import io.selfhostr.plimail.api.models.DeviceLoginBody
import io.selfhostr.plimail.api.models.DeviceLoginChallenge
import io.selfhostr.plimail.api.models.DeviceEnrollmentEnableBody
import io.selfhostr.plimail.api.models.DeviceEnrollmentSetupBody
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.network.ServerUrl
import io.selfhostr.plimail.core.network.bodyOrThrow
import kotlinx.coroutines.CancellationException
import java.io.IOException
import javax.inject.Inject

/** Where a device sign-in stands after a call (`auth.deviceLogin`, specs/api/auth.md#authdevicelogin). */
sealed interface SignInStep {
    data class SignedIn(val session: StoredSession) : SignInStep
    data class NeedsTotp(val challenge: String, val expiresInSeconds: Int) : SignInStep
    data class NeedsEmailCode(val challenge: String, val emailHint: String, val expiresInSeconds: Int) : SignInStep

    /**
     * The server requires a second factor the user has not set up. With an [enrollmentToken] the app enrolls an
     * authenticator itself ([DeviceSignIn.enrollmentSetup], [DeviceSignIn.enrollmentEnable]); a server before
     * that sends none, and the user is sent to the web app.
     */
    data class NeedsEnrollment(val enrollmentToken: String?, val expiresInSeconds: Int?) : SignInStep

    /**
     * The authenticator is on and the device is signed in, but its token is only kept once the user has noted the
     * [recoveryCodes] (shown once): [DeviceSignIn.finishEnrollment] stores it.
     */
    data class Enrolled(val recoveryCodes: List<String>) : SignInStep
    data class CodeResent(val emailHint: String) : SignInStep
}

/** Why a step failed, already sorted for the screen (one message each). */
enum class SignInError {
    Credentials,
    InvalidCode,
    InvalidEmailCode,
    TooManyAttempts,
    TimedOut,
    PasswordSignInDisabled,
    TooManyDevices,
    SmtpDisabled,
    CodeNotSent,
    ResendWait,
    NotPlimail,
    Unreachable,
    Server,
}

/** The secret of a new authenticator and the QR code of it (`data:image/png;base64,...`). */
data class TotpSetup(val secret: String, val qrCode: String)

class SignInException(val error: SignInError, cause: Throwable? = null) : Exception(error.name, cause)

/**
 * The device sign-in: password, then the second factor, ending in a device token kept by [SessionRepository].
 * The 200 answer of `auth.deviceLogin` is a union: the generated client decodes it to a sealed type (signed in,
 * code resent, or a challenge, itself TOTP, email code or enrollment) and [toStep] maps each case to a step.
 */
class DeviceSignIn @Inject constructor(
    private val api: AuthApi,
    private val current: CurrentServer,
    private val sessions: SessionRepository,
) {
    private var server: ServerUrl? = null

    /** The session of a finished enrollment, held back until the recovery codes are noted. */
    private var pendingSession: StoredSession? = null

    suspend fun start(server: ServerUrl, username: String, password: String, deviceName: String): SignInStep {
        this.server = server
        current.set(server, null)
        return call(first = true) {
            api.authDeviceLogin(
                DeviceLoginBody(
                    username = username,
                    password = password,
                    deviceName = deviceName.take(100),
                    platform = DeviceLoginBody.Platform.ANDROID,
                ),
            )
        }
    }

    /** A TOTP code, a recovery code, or the code sent by email: the server knows which the challenge wants. */
    suspend fun verify(challenge: String, code: String, email: Boolean = false): SignInStep =
        call(first = false, email = email) { api.authDeviceLogin(DeviceLoginBody(challenge = challenge, code = code.trim())) }

    suspend fun resend(challenge: String): SignInStep =
        call(first = false, email = true, resend = true) { api.authDeviceLogin(DeviceLoginBody(challenge = challenge, resend = true)) }

    /** A new secret for the enrollment token of the first step (a later call replaces the secret). */
    suspend fun enrollmentSetup(enrollmentToken: String): TotpSetup =
        enrollCall { api.authDeviceEnrollmentSetup(DeviceEnrollmentSetupBody(enrollmentToken)).bodyOrThrow().let { TotpSetup(it.secret, it.qrCode) } }

    /** The first code of the new authenticator: signs the device in, but only [finishEnrollment] keeps the token. */
    suspend fun enrollmentEnable(enrollmentToken: String, code: String): SignInStep.Enrolled = enrollCall {
        val done = api.authDeviceEnrollmentEnable(DeviceEnrollmentEnableBody(enrollmentToken, code.filterNot { it.isWhitespace() })).bodyOrThrow()
        pendingSession = StoredSession(
            serverUrl = server.toString(),
            token = done.token,
            deviceId = done.device.id,
            username = done.user.username,
            expiresAt = done.expiresAt,
        )
        SignInStep.Enrolled(done.recoveryCodes)
    }

    /** The recovery codes are noted: the device is signed in. */
    fun finishEnrollment() {
        val session = pendingSession ?: return
        pendingSession = null
        sessions.signedIn(session)
    }

    private suspend fun <T> enrollCall(request: suspend () -> T): T = try {
        request()
    } catch (e: CancellationException) {
        throw e
    } catch (e: ApiException) {
        throw SignInException(classifyEnrollment(e), e)
    } catch (e: kotlinx.serialization.SerializationException) {
        throw SignInException(SignInError.NotPlimail, e)
    } catch (e: IOException) {
        throw SignInException(SignInError.Unreachable, e)
    }

    private fun classifyEnrollment(e: ApiException): SignInError = when (e.status) {
        // A wrong code can be retyped; an expired or used token cannot.
        400 -> if (e.payload?.error.orEmpty().contains("Invalid code", ignoreCase = true)) SignInError.InvalidCode else SignInError.TimedOut
        409 -> if (e.payload?.code == "too_many_devices") SignInError.TooManyDevices else SignInError.Server
        429 -> SignInError.TooManyAttempts
        else -> SignInError.Server
    }

    private suspend fun call(
        first: Boolean,
        email: Boolean = false,
        resend: Boolean = false,
        request: suspend () -> retrofit2.Response<DeviceLoginResponse>,
    ): SignInStep {
        val body = try {
            request().bodyOrThrow()
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            throw SignInException(classify(e, first, email, resend), e)
        } catch (e: kotlinx.serialization.SerializationException) {
            throw SignInException(SignInError.NotPlimail, e)
        } catch (e: IOException) {
            throw SignInException(SignInError.Unreachable, e)
        }
        return toStep(body)
    }

    internal fun toStep(body: DeviceLoginResponse): SignInStep = when (body) {
        is DeviceLoginResponse.DeviceSignedInBodyValue -> {
            val signedIn = body.value
            val session = StoredSession(
                serverUrl = server.toString(),
                token = signedIn.token,
                deviceId = signedIn.device.id,
                username = signedIn.user.username,
                expiresAt = signedIn.expiresAt,
            )
            sessions.signedIn(session)
            SignInStep.SignedIn(session)
        }
        is DeviceLoginResponse.DeviceLoginCodeResentValue -> SignInStep.CodeResent(body.value.emailHint)
        is DeviceLoginResponse.DeviceLoginChallengeValue -> when (val challenge = body.value) {
            is DeviceLoginChallenge.DeviceLoginEmailCodeValue ->
                challenge.value.let { SignInStep.NeedsEmailCode(it.challenge, it.emailHint, it.expiresIn) }
            is DeviceLoginChallenge.DeviceLoginTotpValue ->
                challenge.value.let { SignInStep.NeedsTotp(it.challenge, it.expiresIn) }
            is DeviceLoginChallenge.DeviceLoginEnrolValue ->
                challenge.value.let { SignInStep.NeedsEnrollment(it.enrollmentToken, it.expiresIn) }
        }
    }

    private fun classify(e: ApiException, first: Boolean, email: Boolean, resend: Boolean): SignInError {
        val message = e.payload?.error.orEmpty()
        return when (e.status) {
            401 -> when {
                first -> SignInError.Credentials
                email -> SignInError.InvalidEmailCode
                else -> SignInError.InvalidCode
            }
            400 -> if (first) SignInError.Server else SignInError.TimedOut
            403 -> SignInError.PasswordSignInDisabled
            409 -> if (e.payload?.code == "too_many_devices") SignInError.TooManyDevices else SignInError.Server
            429 -> if (resend || message.contains("code requests", ignoreCase = true)) SignInError.ResendWait else SignInError.TooManyAttempts
            503 -> if (e.payload?.code == "code_not_sent") SignInError.CodeNotSent else SignInError.SmtpDisabled
            404, 405 -> SignInError.NotPlimail
            else -> SignInError.Server
        }
    }
}
