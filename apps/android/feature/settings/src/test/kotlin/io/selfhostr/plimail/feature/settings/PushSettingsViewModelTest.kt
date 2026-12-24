package io.selfhostr.plimail.feature.settings

import io.selfhostr.plimail.core.push.PushProblem
import io.selfhostr.plimail.core.push.PushState
import io.selfhostr.plimail.api.endpoints.PushApi
import io.selfhostr.plimail.core.push.FcmTokens
import io.selfhostr.plimail.core.push.InMemoryPushStore
import io.selfhostr.plimail.core.push.PushAppInfo
import io.selfhostr.plimail.core.push.PushDeviceApi
import io.selfhostr.plimail.core.push.PushRegistrar
import io.selfhostr.plimail.core.push.PushRelayClient
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private class TestFcm(override val available: Boolean) : FcmTokens {
    override suspend fun token() = "fcm-1"
    override suspend fun delete() {}
}

private const val VAPID = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"

class PushSettingsViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val relayUrl = mock.server.url("/").toString().trimEnd('/')
    private val store = InMemoryPushStore()

    @AfterEach
    fun close() = mock.close()

    private fun viewModel(fcm: Boolean = true) = PushSettingsViewModel(
        PushRegistrar(mock.api<PushApi>(), mock.api<PushDeviceApi>(), PushRelayClient(), store, TestFcm(fcm), mock.current, PushAppInfo("0.1.0", "fr-CH")),
    )

    private fun serverReady() {
        routes.on("GET /api/push/config", 200, """{"vapidPublicKey":"$VAPID","relayUrl":"$relayUrl"}""")
        routes.on("POST /register", 201, """{"endpoint":"$relayUrl/push/rt-1","token":"rt-1"}""")
        routes.on(
            "POST /api/push/devices",
            200,
            """{"device":{"id":"i-1","platform":"android","deviceTokenId":"d1","appVersion":"0.1.0","locale":"fr-CH","previews":false,
               "createdAt":"2026-12-04T10:00:00.000Z","updatedAt":"2026-12-04T10:00:00.000Z","lastPushAt":null}}""",
        )
        routes.on("DELETE /api/push/devices/i-1", 200, """{"ok":true}""")
        routes.on("DELETE /register/rt-1", 204, "")
    }

    @Test
    fun `a build without Firebase says so and asks nothing`() = runTest {
        val vm = viewModel(fcm = false)
        assertEquals(PushAvailability.NoAppConfig, vm.state.value.availability)
        assertTrue(routes.requests.isEmpty())
    }

    @Test
    fun `a server without relay says so`() = runTest {
        routes.on("GET /api/push/config", 200, """{"vapidPublicKey":null,"relayUrl":null}""")
        val s = viewModel().state.until { it.availability != PushAvailability.Loading }
        assertEquals(PushAvailability.NoServerRelay, s.availability)
        assertFalse(s.enabled)
    }

    @Test
    fun `the switch registers this phone, then unregisters it`() = runTest {
        serverReady()
        val vm = viewModel()
        vm.state.until { it.availability == PushAvailability.Ready }

        vm.setEnabled(true)
        val on = vm.state.until { !it.busy }
        assertTrue(on.enabled)
        assertNull(on.error)
        assertEquals(1, routes.calls("POST /api/push/devices").size)
        assertTrue(store.state!!.enabled)

        vm.setEnabled(false)
        val off = vm.state.until { !it.busy }
        assertFalse(off.enabled)
        assertEquals(1, routes.calls("DELETE /api/push/devices/i-1").size)
        assertEquals(1, routes.calls("DELETE /register/rt-1").size)
    }

    @Test
    fun `too many devices, the switch goes back off with the reason`() = runTest {
        serverReady()
        routes.reset("POST /api/push/devices")
        routes.on("POST /api/push/devices", 409, """{"error":"Too many devices registered: remove one first."}""")
        val vm = viewModel()
        vm.state.until { it.availability == PushAvailability.Ready }
        vm.setEnabled(true)
        val s = vm.state.until { !it.busy }
        assertFalse(s.enabled)
        assertEquals(PushError.TooManyDevices, s.error)
    }

    @Test
    fun `a 503 to the registration, the server has no push after all`() = runTest {
        serverReady()
        routes.reset("POST /api/push/devices")
        routes.on("POST /api/push/devices", 503, """{"error":"Native push is not configured on this server."}""")
        val vm = viewModel()
        vm.state.until { it.availability == PushAvailability.Ready }
        vm.setEnabled(true)
        val s = vm.state.until { !it.busy }
        assertFalse(s.enabled)
        assertEquals(PushAvailability.NoServerRelay, s.availability)
    }

    @Test
    fun `the permission refused, push stays off, with the reason`() = runTest {
        serverReady()
        val vm = viewModel()
        vm.state.until { it.availability == PushAvailability.Ready }
        vm.permissionDenied()
        assertEquals(PushError.PermissionDenied, vm.state.value.error)
        assertFalse(vm.state.value.enabled)
        assertTrue(routes.calls("POST /api/push/devices").isEmpty())
    }

    @Test
    fun `a phone that gets nothing any more says so, and the button puts it right`() = runTest {
        serverReady()
        store.state = PushState.fresh().copy(enabled = true, problem = PushProblem.NotRegistered, triedAt = System.currentTimeMillis())
        val vm = viewModel()
        val lost = vm.state.until { it.availability == PushAvailability.Ready && it.problem != null }
        assertTrue(lost.enabled)
        vm.repair()
        val back = vm.state.until { !it.busy && it.problem == null }
        assertTrue(back.enabled)
        assertEquals("i-1", store.state!!.registration!!.installId)
    }

    @Test
    fun `what opening the screen can repair is never shown`() = runTest {
        serverReady()
        store.state = PushState.fresh().copy(enabled = true, problem = PushProblem.NotRegistered)
        viewModel().state.until { it.availability == PushAvailability.Ready && it.problem == null }
        assertEquals("i-1", store.state!!.registration!!.installId)
    }
}
