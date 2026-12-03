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
        mock.enqueueJson(200, """{"requiresMFAEnrollment":true}""")
        assertEquals(SignInStep.NeedsEnrollment, signIn.start(server, "alice", "pw", "Pixel"))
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
