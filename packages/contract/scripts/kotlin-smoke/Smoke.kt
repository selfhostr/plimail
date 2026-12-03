// Run by scripts/kotlin-client.sh inside the generated Kotlin client: it must compile against the generated
// models, and each answer below (shaped like a real server answer) must decode to the expected variant.
import io.plimail.client.infrastructure.Serializer
import io.plimail.client.models.*

private inline fun <reified T> decode(json: String): T = Serializer.kotlinxSerializationJson.decodeFromString(json)

private fun check(ok: Boolean, what: String) {
    if (!ok) throw IllegalStateException("smoke: $what")
    println("ok: $what")
}

fun main() {
    val user = """{"id":"7d0c3f9e-1b2a-4c3d-8e9f-0a1b2c3d4e5f","username":"a","displayName":null,"avatar":null,"isAdmin":false,"totpEnabled":false,"extra":1}"""
    check(decode<LoginResponse>("""{"user":$user}""") is LoginResponse.SignedInBodyValue, "login signed in")
    val totp = decode<LoginResponse>("""{"requiresTOTP":true,"deviceTrustAvailable":true}""")
    check(totp is LoginResponse.LoginChallengeValue && totp.value is LoginChallenge.LoginTotpChallengeValue, "login totp")
    val email = decode<LoginResponse>("""{"requiresEmailOTP":true,"emailHint":"a***@b.c","deviceTrustAvailable":false}""")
    check(email is LoginResponse.LoginChallengeValue && email.value is LoginChallenge.LoginEmailOtpChallengeValue, "login email otp")
    val mfa = decode<LoginResponse>("""{"requiresMFAEnrollment":true}""")
    check(mfa is LoginResponse.LoginChallengeValue && mfa.value is LoginChallenge.LoginMfaEnrollmentChallengeValue, "login mfa enrollment")
    check(decode<Reminder>("""{"kind":"absolute","at":"2026-12-03T10:00:00Z"}""") is Reminder.AbsoluteWrapper, "reminder absolute")
    check(decode<Reminder>("""{"kind":"relative","minutes":15}""") is Reminder.RelativeWrapper, "reminder relative")
    check(decode<ConnectionProbe>("""{"ok":false,"code":"ms_imap_disabled_personal","error":"x"}""") is ConnectionProbe.ConnectionProbeFailedValue, "probe failed")
    check(decode<ConnectionProbe>("""{"ok":true}""") is ConnectionProbe.ConnectionProbeOkValue, "probe ok")
    check(decode<PasskeyStatus>("""{"available":false,"reason":"ip"}""") is PasskeyStatus.PasskeyUnavailableValue, "passkey unavailable")
}
