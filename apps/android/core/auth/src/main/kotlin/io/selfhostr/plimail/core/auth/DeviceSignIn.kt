package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.api.models.AuthDeviceLogin200Response
import io.selfhostr.plimail.api.models.DeviceLoginBody
import io.selfhostr.plimail.api.models.DeviceLoginChallenge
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

    /** The server requires a second factor the user has not set up: enrollment is done on the web. */
    data object NeedsEnrollment : SignInStep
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
    ResendWait,
    NotPlimail,
    Unreachable,
    Server,
}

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

    private suspend fun call(
        first: Boolean,
        email: Boolean = false,
        resend: Boolean = false,
        request: suspend () -> retrofit2.Response<AuthDeviceLogin200Response>,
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

    internal fun toStep(body: AuthDeviceLogin200Response): SignInStep = when (body) {
        is AuthDeviceLogin200Response.DeviceSignedInBodyValue -> {
            val signedIn = body.value
            val session = StoredSession(
                serverUrl = server.toString(),
                token = signedIn.token,
                deviceId = signedIn.device.id,
                username = signedIn.user.username,
            )
            sessions.signedIn(session)
            SignInStep.SignedIn(session)
        }
        is AuthDeviceLogin200Response.AuthSendEmailOtp200ResponseValue -> SignInStep.CodeResent(body.value.emailHint)
        is AuthDeviceLogin200Response.DeviceLoginChallengeValue -> when (val challenge = body.value) {
            is DeviceLoginChallenge.DeviceLoginChallengeAnyOfValue ->
                challenge.value.let { SignInStep.NeedsEmailCode(it.challenge, it.emailHint, it.expiresIn) }
            is DeviceLoginChallenge.DeviceLoginChallengeAnyOf1Value ->
                challenge.value.let { SignInStep.NeedsTotp(it.challenge, it.expiresIn) }
            is DeviceLoginChallenge.DeviceLoginChallengeAnyOf2Value -> SignInStep.NeedsEnrollment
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
            503 -> SignInError.SmtpDisabled
            404, 405 -> SignInError.NotPlimail
            else -> SignInError.Server
        }
    }
}
