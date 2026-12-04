package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.ServerUrl
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

/** `auth.deviceLogin` against a mock server, with the answers of specs/api/auth.md#authdevicelogin. */
class DeviceSignInTest {
    private val mock = MockServer()
    private val store = InMemorySessionStore()
    private val sessions = SessionRepository(store, mock.current)
    private val signIn = DeviceSignIn(mock.api<AuthApi>(), mock.current, sessions)
    private val server = ServerUrl.parse(mock.server.url("/").toString())!!

    @AfterEach
    fun close() = mock.close()

    private val signedIn = """
        {"token":"plmd_abc","device":{"id":"6f1c2b9e-1d2a-4c55-9a43-1b9f6f0d2c11","name":"Pixel 8","platform":"android",
        "createdAt":"2026-12-03T10:00:00.000Z","lastUsedAt":null,"lastIp":null,"current":false},
        "user":{"id":"0b8f4a3e-6a59-4d9f-8f8e-2d7c1c0e9a10","username":"alice","isAdmin":false,"totpEnabled":true,"displayName":null,"avatar":null}}
    """.trimIndent()

    @Test
    fun `password only signs the device in and stores the token`() = runTest {
        mock.enqueueJson(200, signedIn)
        val step = signIn.start(server, "alice", "secret", "Pixel 8")
        assertTrue(step is SignInStep.SignedIn)
        assertEquals("plmd_abc", store.read()?.token)
        assertEquals("alice", store.read()?.username)
        assertTrue(sessions.state.value is AuthState.SignedIn)

        val request = mock.server.takeRequest()
        assertEquals("/api/auth/device-login", request.path)
        assertNull(request.getHeader("Authorization"))
        val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals("alice", body["username"]?.jsonPrimitive?.content)
        assertEquals("android", body["platform"]?.jsonPrimitive?.content)
        assertEquals("Pixel 8", body["deviceName"]?.jsonPrimitive?.content)
        assertNull(body["challenge"])
    }

    @Test
    fun `TOTP challenge then code`() = runTest {
        mock.enqueueJson(200, """{"requiresTOTP":true,"challenge":"ch1","expiresIn":300}""")
        val step = signIn.start(server, "alice", "secret", "Pixel 8")
        assertEquals(SignInStep.NeedsTotp("ch1", 300), step)

        mock.enqueueJson(200, signedIn)
        assertTrue(signIn.verify("ch1", " 123456 ") is SignInStep.SignedIn)
        mock.server.takeRequest()
        val body = Json.parseToJsonElement(mock.server.takeRequest().body.readUtf8()).jsonObject
        assertEquals("ch1", body["challenge"]?.jsonPrimitive?.content)
        assertEquals("123456", body["code"]?.jsonPrimitive?.content)
        assertNull(body["password"])
    }

    @Test
    fun `email code challenge, resend, enrollment`() = runTest {
        mock.enqueueJson(200, """{"requiresEmailOTP":true,"emailHint":"a***@example.org","challenge":"ch2","expiresIn":600}""")
        assertEquals(SignInStep.NeedsEmailCode("ch2", "a***@example.org", 600), signIn.start(server, "alice", "pw", "Pixel"))
        mock.enqueueJson(200, """{"ok":true,"emailHint":"a***@example.org"}""")
        assertEquals(SignInStep.CodeResent("a***@example.org"), signIn.resend("ch2"))
        // A server before the enrollment routes sends no token: the app sends the user to the web.
        mock.enqueueJson(200, """{"requiresMFAEnrollment":true}""")
        assertEquals(SignInStep.NeedsEnrollment(null, null), signIn.start(server, "alice", "pw", "Pixel"))
    }

    @Test
    fun `enrollment setup, then the first code signs in only once the codes are noted`() = runTest {
        mock.enqueueJson(200, """{"requiresMFAEnrollment":true,"enrollmentToken":"tok","expiresIn":600}""")
        assertEquals(SignInStep.NeedsEnrollment("tok", 600), signIn.start(server, "alice", "pw", "Pixel"))
        mock.server.takeRequest()

        mock.enqueueJson(200, """{"secret":"JBSWY3DPEHPK3PXP","qrCode":"data:image/png;base64,AAAA"}""")
        assertEquals(TotpSetup("JBSWY3DPEHPK3PXP", "data:image/png;base64,AAAA"), signIn.enrollmentSetup("tok"))
        val setup = mock.server.takeRequest()
        assertEquals("/api/auth/device-login/enrollment/setup", setup.path)
        assertEquals("tok", Json.parseToJsonElement(setup.body.readUtf8()).jsonObject["enrollmentToken"]?.jsonPrimitive?.content)

        mock.enqueueJson(200, signedIn.dropLast(1) + ""","recoveryCodes":["aaaa-bbbb","cccc-dddd"]}""")
        assertEquals(listOf("aaaa-bbbb", "cccc-dddd"), signIn.enrollmentEnable("tok", " 123 456 ").recoveryCodes)
        val enable = mock.server.takeRequest()
        assertEquals("/api/auth/device-login/enrollment/enable", enable.path)
        assertEquals("123456", Json.parseToJsonElement(enable.body.readUtf8()).jsonObject["code"]?.jsonPrimitive?.content)
        // The token is not kept yet: leaving the screen now must not sign the app in.
        assertNull(store.read())
        assertTrue(sessions.state.value !is AuthState.SignedIn)

        signIn.finishEnrollment()
        assertEquals("plmd_abc", store.read()?.token)
        assertTrue(sessions.state.value is AuthState.SignedIn)
    }

    @Test
    fun `enrollment errors are sorted for the screen`() = runTest {
        suspend fun enable(status: Int, body: String): SignInError {
            mock.enqueueJson(status, body)
            return assertThrows<SignInException> { signIn.enrollmentEnable("tok", "000000") }.error
        }
        assertEquals(SignInError.InvalidCode, enable(400, """{"error":"Invalid code, check your device clock and try again."}"""))
        assertEquals(SignInError.TimedOut, enable(400, """{"error":"Session expired. Please log in again."}"""))
        assertEquals(SignInError.TooManyAttempts, enable(429, """{"error":"Too many attempts. Please log in again."}"""))
        mock.enqueueJson(503, """{"error":"The sign-in code could not be sent","code":"code_not_sent"}""")
        assertEquals(SignInError.CodeNotSent, assertThrows<SignInException> { signIn.start(server, "alice", "pw", "Pixel") }.error)
    }

    @Test
    fun `errors are sorted for the screen`() = runTest {
        suspend fun first(status: Int, body: String): SignInError {
            mock.enqueueJson(status, body)
            return assertThrows<SignInException> { signIn.start(server, "alice", "pw", "Pixel") }.error
        }
        assertEquals(SignInError.Credentials, first(401, """{"error":"Invalid credentials"}"""))
        assertEquals(SignInError.TooManyAttempts, first(429, """{"error":"Too many login attempts"}"""))
        assertEquals(SignInError.PasswordSignInDisabled, first(403, """{"error":"Password sign-in is disabled"}"""))
        assertEquals(
            SignInError.TooManyDevices,
            first(409, """{"error":"Too many devices are signed in.","code":"too_many_devices"}"""),
        )
        assertEquals(SignInError.NotPlimail, first(404, "<html>not found</html>"))
        assertEquals(SignInError.NotPlimail, first(200, """{"hello":"world"}"""))

        mock.enqueueJson(401, """{"error":"Invalid code"}""")
        assertEquals(SignInError.InvalidCode, assertThrows<SignInException> { signIn.verify("ch", "000000") }.error)
        mock.enqueueJson(401, """{"error":"Invalid or expired code"}""")
        assertEquals(SignInError.InvalidEmailCode, assertThrows<SignInException> { signIn.verify("ch", "000000", email = true) }.error)
        mock.enqueueJson(400, """{"error":"Authentication timed out. Please log in again."}""")
        assertEquals(SignInError.TimedOut, assertThrows<SignInException> { signIn.verify("ch", "000000") }.error)
        assertTrue(store.read() == null)
    }

    @Test
    fun `an unreachable server is reported as such`() = runTest {
        val dead = ServerUrl.parse("http://127.0.0.1:1")!!
        assertEquals(SignInError.Unreachable, assertThrows<SignInException> { signIn.start(dead, "a", "b", "c") }.error)
    }
}
