package io.selfhostr.plimail.feature.login

import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.DeviceName
import io.selfhostr.plimail.core.auth.DeviceSignIn
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.SignInError
import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

class LoginViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer()
    // The view model points the client at the typed address: a fresh CurrentServer, as in the app.
    private val current = CurrentServer()
    private val retrofit = io.selfhostr.plimail.core.network.PlimailHttp.let { it.retrofit(it.client(current)) }
    private val sessions = SessionRepository(InMemorySessionStore(), current)
    private val lock = AppLock(InMemoryLockPrefs(), sessions, retrofit.create(AuthApi::class.java), java.time.Clock.systemUTC())
    private val vm = LoginViewModel(DeviceSignIn(retrofit.create(AuthApi::class.java), current, sessions), DeviceName { "Pixel 8" }, sessions, lock)
    private val address = mock.server.url("/").toString()

    @AfterEach
    fun close() = mock.close()

    private fun fill() {
        vm.useCredentials()
        vm.onServer(address)
        vm.onUsername(" alice ")
        vm.onPassword("secret")
    }

    @Test
    fun `the welcome has no server, the credentials form checks every field without a call`() {
        assertEquals(LoginStep.Welcome, vm.state.value.step)
        vm.useCredentials()
        assertEquals(LoginStep.Credentials, vm.state.value.step)

        vm.submitCredentials()
        assertEquals(FieldError.Required, vm.state.value.serverError)
        assertEquals(FieldError.Required, vm.state.value.usernameError)
        assertEquals(FieldError.Required, vm.state.value.passwordError)

        vm.onServer("http://example.org")
        vm.onUsername("alice")
        vm.onPassword("secret")
        vm.submitCredentials()
        assertEquals(FieldError.ServerUrl, vm.state.value.serverError)
        assertEquals(null, vm.state.value.usernameError)
        assertEquals(LoginStep.Credentials, vm.state.value.step)
        assertEquals(false, vm.state.value.loading)

        vm.backToWelcome()
        assertEquals(LoginStep.Welcome, vm.state.value.step)
        assertEquals(null, vm.state.value.serverError)
        assertEquals("", vm.state.value.password)
        assertEquals("alice", vm.state.value.username)
        assertEquals(0, mock.server.requestCount)
    }

    @Test
    fun `password, TOTP, then signed in`() = runTest {
        fill()
        mock.enqueueJson(200, """{"requiresTOTP":true,"challenge":"ch","expiresIn":300}""")
        vm.state.test {
            assertEquals(LoginStep.Credentials, awaitItem().step)
            vm.submitCredentials()
            assertTrue(awaitItem().loading)
            val totp = awaitItem()
            assertEquals(LoginStep.Totp("ch"), totp.step)
            assertEquals("", totp.password)

            vm.onCode("12345")
            awaitItem()
            mock.enqueueJson(401, """{"error":"Invalid code"}""")
            vm.submitCode()
            assertTrue(awaitItem().loading)
            val wrong = awaitItem()
            assertEquals(SignInError.InvalidCode, wrong.error)
            assertEquals(LoginStep.Totp("ch"), wrong.step)

            vm.toggleRecovery()
            assertEquals(LoginStep.Totp("ch", recovery = true), awaitItem().step)
            vm.onCode("abcd-efgh")
            awaitItem()
            mock.enqueueJson(
                200,
                """{"token":"plmd_x","device":{"id":"d1","name":"Pixel 8","platform":"android","createdAt":"2026-12-03T10:00:00Z","current":false},
                "user":{"id":"u1","username":"alice","isAdmin":false,"totpEnabled":true},"recoveryCodesRemaining":7}""",
            )
            vm.submitCode()
            assertTrue(awaitItem().loading)
            assertEquals(LoginStep.Done, awaitItem().step)
        }
        assertTrue(sessions.state.value is AuthState.SignedIn)
    }

    @Test
    fun `a timed out challenge goes back to the password`() = runTest {
        fill()
        mock.enqueueJson(200, """{"requiresEmailOTP":true,"emailHint":"a***@example.org","challenge":"ch","expiresIn":600}""")
        vm.submitCredentials()
        vm.state.test {
            var s = awaitItem()
            while (s.loading) s = awaitItem()
            assertEquals(LoginStep.EmailCode("ch", "a***@example.org"), s.step)
            mock.enqueueJson(200, """{"ok":true,"emailHint":"a***@example.org"}""")
            vm.resend()
            assertTrue(awaitItem().loading)
            assertEquals(LoginStep.EmailCode("ch", "a***@example.org", resent = true), awaitItem().step)
            vm.onCode("111111")
            awaitItem()
            mock.enqueueJson(400, """{"error":"Authentication timed out. Please log in again."}""")
            vm.submitCode()
            assertTrue(awaitItem().loading)
            val back = awaitItem()
            assertEquals(LoginStep.Credentials, back.step)
            assertEquals(SignInError.TimedOut, back.error)
            assertEquals("alice", back.username.trim())
        }
    }

    private val signedIn = """{"token":"plmd_e","device":{"id":"d1","name":"Pixel 8","platform":"android","createdAt":"2026-12-03T10:00:00Z","current":false},
        "user":{"id":"u1","username":"alice","isAdmin":false,"totpEnabled":true},"recoveryCodes":["aaaa-bbbb","cccc-dddd"]}"""

    @Test
    fun `enrollment secret, code, recovery codes, then signed in only when they are noted`() = runTest {
        fill()
        mock.enqueueJson(200, """{"requiresMFAEnrollment":true,"enrollmentToken":"tok","expiresIn":600}""")
        mock.enqueueJson(200, """{"secret":"JBSWY3DPEHPK3PXP","qrCode":"data:image/png;base64,AAAA"}""")
        vm.submitCredentials()
        vm.state.test {
            var s = awaitItem()
            while (s.loading || (s.step as? LoginStep.Enrollment)?.setup == null) s = awaitItem()
            // The secret, then the codes: out of screenshots and of the recents.
            assertTrue(lock.secureNow())
            assertEquals("JBSWY3DPEHPK3PXP", (s.step as LoginStep.Enrollment).setup?.secret)

            vm.submitEnrollment()
            assertEquals(FieldError.Required, awaitItem().codeError)
            vm.onCode("123456")
            awaitItem()
            mock.enqueueJson(400, """{"error":"Invalid code, check your device clock and try again."}""")
            vm.submitEnrollment()
            assertTrue(awaitItem().loading)
            val wrong = awaitItem()
            assertEquals(SignInError.InvalidCode, wrong.error)
            assertTrue(wrong.step is LoginStep.Enrollment)

            mock.enqueueJson(200, signedIn)
            vm.submitEnrollment()
            assertTrue(awaitItem().loading)
            val codes = awaitItem()
            assertEquals(LoginStep.RecoveryCodes(listOf("aaaa-bbbb", "cccc-dddd")), codes.step)
            assertTrue(sessions.state.value !is AuthState.SignedIn)

            vm.finishEnrollment()
            expectNoEvents()
            assertTrue(sessions.state.value !is AuthState.SignedIn)
            vm.onCodesNoted(true)
            awaitItem()
            assertTrue(lock.secureNow())
            vm.finishEnrollment()
            assertEquals(LoginStep.Done, awaitItem().step)
            assertFalse(lock.secureNow())
        }
        assertTrue(sessions.state.value is AuthState.SignedIn)
    }

    @Test
    fun `an expired enrollment goes back to the password`() = runTest {
        fill()
        mock.enqueueJson(200, """{"requiresMFAEnrollment":true,"enrollmentToken":"tok","expiresIn":600}""")
        mock.enqueueJson(200, """{"secret":"JBSWY3DPEHPK3PXP","qrCode":"data:image/png;base64,AAAA"}""")
        vm.submitCredentials()
        vm.state.test {
            var s = awaitItem()
            while (s.loading || (s.step as? LoginStep.Enrollment)?.setup == null) s = awaitItem()
            vm.onCode("123456")
            awaitItem()
            mock.enqueueJson(400, """{"error":"Session expired. Please log in again."}""")
            vm.submitEnrollment()
            assertTrue(awaitItem().loading)
            val back = awaitItem()
            assertEquals(LoginStep.Credentials, back.step)
            assertEquals(SignInError.TimedOut, back.error)
            assertFalse(lock.secureNow())
        }
    }
}
