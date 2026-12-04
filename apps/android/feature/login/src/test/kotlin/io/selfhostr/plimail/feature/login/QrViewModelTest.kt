package io.selfhostr.plimail.feature.login

import app.cash.turbine.ReceiveTurbine
import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.auth.AppLock
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.DeviceName
import io.selfhostr.plimail.core.auth.InMemoryLockPrefs
import io.selfhostr.plimail.core.auth.InMemorySessionStore
import io.selfhostr.plimail.core.auth.QrApproval
import io.selfhostr.plimail.core.auth.QrError
import io.selfhostr.plimail.core.auth.QrPairing
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.StoredSession
import io.selfhostr.plimail.core.network.CurrentServer
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

/** The QR screen's steps against a mock server: flow A signed out, flow B signed in. */
class QrViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer()
    private val current = CurrentServer()
    private val api = PlimailHttp.let { it.retrofit(it.client(current)) }.create(AuthApi::class.java)
    private val store = InMemorySessionStore()
    private val sessions = SessionRepository(store, current)
    private val lockPrefs = InMemoryLockPrefs()
    // Lazy: a test sets the lock prefs first (AppLock reads them when built).
    private val vm by lazy {
        QrViewModel(
            QrPairing(api, current, sessions),
            QrApproval(api, current),
            sessions,
            DeviceName { "Pixel 8" },
            AppLock(lockPrefs, sessions, api, java.time.Clock.systemUTC()),
        )
    }
    private val base = mock.server.url("/").toString().trimEnd('/')
    private val code = "c".repeat(43)
    private val id = "r".repeat(43)

    @AfterEach
    fun close() = mock.close()

    private suspend fun ReceiveTurbine<QrUiState>.until(predicate: (QrUiState) -> Boolean): QrUiState {
        while (true) {
            val item = awaitItem()
            if (predicate(item)) return item
        }
    }

    private fun signIn() = sessions.signedIn(StoredSession(base, "plmd_me", "d1", "alice"))

    private val completed = """
        {"status":"completed","token":"plmd_qr","device":{"id":"6f1c2b9e-1d2a-4c55-9a43-1b9f6f0d2c11","name":"Pixel 8",
        "platform":"android","createdAt":"2026-12-04T10:00:00.000Z","lastUsedAt":null,"lastIp":null,"current":false},
        "user":{"id":"0b8f4a3e-6a59-4d9f-8f8e-2d7c1c0e9a10","username":"alice","isAdmin":false,"totpEnabled":true,"displayName":null,"avatar":null}}
    """.trimIndent()

    @Test
    fun `codes that are not for this phone keep the camera on, without a call`() {
        vm.onScanned("https://example.org/")
        assertEquals(ScanError.NotPlimail, vm.state.value.scanError)
        vm.onScanned("$base/qr#login=$id")
        assertEquals(ScanError.NeedsSignIn, vm.state.value.scanError)
        signIn()
        vm.onScanned("$base/qr#pair=$code")
        assertEquals(ScanError.AlreadySignedIn, vm.state.value.scanError)
        assertEquals(QrStep.Scanning, vm.state.value.step)
        assertEquals(0, mock.server.requestCount)
    }

    @Test
    fun `flow A shows the server, claims, waits for the computer, then signs in`() = runTest {
        vm.onScanned("$base/qr#pair=$code")
        assertEquals(QrStep.PairConfirm(base), vm.state.value.step)
        assertEquals(0, mock.server.requestCount)

        mock.enqueueJson(200, """{"id":"$id","status":"claimed","expiresAt":"2026-12-04T10:02:00.000Z","expiresIn":120}""")
        mock.enqueueJson(200, """{"status":"claimed","expiresAt":"2026-12-04T10:02:00.000Z"}""")
        mock.enqueueJson(200, completed)
        vm.state.test {
            vm.confirmPair()
            assertEquals(QrStep.PairWaiting(base, "Pixel 8"), until { it.step is QrStep.PairWaiting }.step)
            until { it.step == QrStep.PairDone }
            cancelAndIgnoreRemainingEvents()
        }
        assertTrue(sessions.state.value is AuthState.SignedIn)
        assertEquals("plmd_qr", store.read()?.token)
        assertEquals(3, mock.server.requestCount)
    }

    @Test
    fun `flow A refused on the computer, then scan again`() = runTest {
        vm.onScanned("$base/qr#pair=$code")
        mock.enqueueJson(200, """{"id":"$id","status":"claimed","expiresAt":"2026-12-04T10:02:00.000Z","expiresIn":120}""")
        mock.enqueueJson(403, """{"error":"The pairing was refused on the computer","code":"denied"}""")
        vm.state.test {
            vm.confirmPair()
            assertEquals(QrStep.Failed(QrError.Denied), until { it.step is QrStep.Failed }.step)
            cancelAndIgnoreRemainingEvents()
        }
        vm.retry()
        assertEquals(QrUiState(), vm.state.value)
        assertTrue(store.read() == null)
    }

    private val scanned = """
        {"id":"$id","status":"scanned","createdAt":"2026-12-04T10:00:00.000Z","expiresAt":"2026-12-04T10:02:00.000Z",
        "requester":{"ip":"203.0.113.7","location":{"city":"Lausanne","country":"Suisse"},"browser":"Firefox 140","os":"Linux",
        "userAgent":"Mozilla/5.0","sameNetwork":false},"pinRequired":true}
    """.trimIndent()

    @Test
    fun `flow B shows who asks, asks the PIN again after a wrong one, then approves`() = runTest {
        signIn()
        mock.enqueueJson(200, scanned)
        vm.state.test {
            vm.onScanned("$base/qr#login=$id")
            val approve = until { it.step is QrStep.Approve }.step as QrStep.Approve
            assertEquals(id, approve.id)
            assertEquals("Firefox 140", approve.info.browser)
            assertEquals("Lausanne", approve.info.city)
            assertEquals("alice", approve.info.account)
            assertEquals(false, approve.info.sameNetwork)
            assertTrue(approve.info.pinRequired)

            vm.approve()
            assertEquals(QrError.PinRequired, until { it.pinError != null }.pinError)

            vm.onPin("12a34")
            assertEquals("1234", until { it.pin == "1234" }.pin)
            mock.enqueueJson(403, """{"error":"Incorrect PIN","code":"wrong_pin"}""")
            vm.approve()
            val wrong = until { it.pinError == QrError.WrongPin }
            assertTrue(wrong.step is QrStep.Approve)
            assertEquals("", wrong.pin)

            vm.onPin("4321")
            mock.enqueueJson(200, """{"ok":true}""")
            vm.approve()
            until { it.step == QrStep.Approved }
            cancelAndIgnoreRemainingEvents()
        }
        assertEquals("/api/auth/qr/logins/$id/scan", mock.server.takeRequest().path)
        mock.server.takeRequest()
        assertTrue(mock.server.takeRequest().body.readUtf8().contains("\"pin\":\"4321\""))
    }

    @Test
    fun `flow B deny, and a QR of another server is refused`() = runTest {
        signIn()
        vm.onScanned("https://evil.example/qr#login=$id")
        assertEquals(QrStep.Failed(QrError.OtherServer), vm.state.value.step)
        assertEquals(0, mock.server.requestCount)
        vm.scanAgain()

        val noPin = scanned.replace("\"pinRequired\":true", "\"pinRequired\":false")
        mock.enqueueJson(200, noPin)
        mock.enqueueJson(200, """{"ok":true}""")
        vm.state.test {
            vm.onScanned("$base/qr#login=$id")
            until { it.step is QrStep.Approve }
            vm.deny()
            until { it.step == QrStep.Refused }
            cancelAndIgnoreRemainingEvents()
        }
        mock.server.takeRequest()
        assertEquals("/api/auth/qr/logins/$id/deny", mock.server.takeRequest().path)
    }

    @Test
    fun `flow B not me refuses, then asks to open the sessions once`() = runTest {
        signIn()
        mock.enqueueJson(200, scanned.replace("\"pinRequired\":true", "\"pinRequired\":false"))
        mock.enqueueJson(200, """{"ok":true}""")
        vm.state.test {
            vm.onScanned("$base/qr#login=$id")
            until { it.step is QrStep.Approve }
            assertFalse(vm.state.value.openSessions)
            vm.notMe()
            val s = until { it.step == QrStep.Refused }
            assertTrue(s.openSessions)
            cancelAndIgnoreRemainingEvents()
        }
        mock.server.takeRequest()
        assertEquals("/api/auth/qr/logins/$id/deny", mock.server.takeRequest().path)
        vm.sessionsOpened()
        assertFalse(vm.state.value.openSessions)
    }

    @Test
    fun `flow B asks the PIN of the app lock, at its length`() = runTest {
        lockPrefs.hasPin = true
        lockPrefs.pinLength = 4
        signIn()
        mock.enqueueJson(200, scanned.replace("\"pinRequired\":true", "\"pinRequired\":false"))
        vm.state.test {
            vm.onScanned("$base/qr#login=$id")
            val approve = until { it.step is QrStep.Approve }.step as QrStep.Approve
            assertTrue(approve.info.pinRequired)
            vm.onPin("123456")
            assertEquals("1234", until { it.pin.isNotEmpty() }.pin)
            cancelAndIgnoreRemainingEvents()
        }
    }

    @Test
    fun `flow B five wrong PINs cancel the request`() = runTest {
        signIn()
        mock.enqueueJson(200, scanned)
        mock.enqueueJson(429, """{"error":"Too many attempts. Please try again later."}""")
        vm.state.test {
            vm.onScanned("$base/qr#login=$id")
            until { it.step is QrStep.Approve }
            vm.onPin("0000")
            vm.approve()
            assertEquals(QrStep.Failed(QrError.TooManyAttempts), until { it.step is QrStep.Failed }.step)
            cancelAndIgnoreRemainingEvents()
        }
    }
}
