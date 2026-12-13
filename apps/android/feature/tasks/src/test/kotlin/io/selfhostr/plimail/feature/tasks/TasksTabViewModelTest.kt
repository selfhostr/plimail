package io.selfhostr.plimail.feature.tasks

import app.cash.turbine.test
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.SocketPolicy
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

class TasksTabViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer()
    private val store = object : TasksEnabledStore {
        override var enabled = false
    }

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `the tab is off until the preferences say tasksEnabled`() = runTest {
        mock.enqueueJson(200, """{"tasksEnabled":false}""")
        val vm = TasksTabViewModel(mock.api<AuthApi>(), store)
        vm.enabled.test {
            assertFalse(awaitItem())
            expectNoEvents()
        }
        assertFalse(store.enabled)
    }

    @Test
    fun `tasksEnabled shows the tab and is remembered for the next start`() = runTest {
        mock.enqueueJson(200, """{"tasksEnabled":true}""")
        val vm = TasksTabViewModel(mock.api<AuthApi>(), store)
        vm.enabled.test {
            if (!awaitItem()) assertTrue(awaitItem())
        }
        assertTrue(store.enabled)
    }

    @Test
    fun `turning tasks off removes the tab on the next ask`() = runTest {
        store.enabled = true
        mock.enqueueJson(200, """{"tasksEnabled":false}""")
        val vm = TasksTabViewModel(mock.api<AuthApi>(), store)
        vm.enabled.test {
            if (awaitItem()) assertFalse(awaitItem())
        }
        assertFalse(store.enabled)
    }

    @Test
    fun `an unreachable server leaves the tab as it was`() = runTest {
        store.enabled = true
        mock.server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START))
        val vm = TasksTabViewModel(mock.api<AuthApi>(), store)
        vm.enabled.test {
            assertTrue(awaitItem())
            expectNoEvents()
        }
        assertTrue(store.enabled)
    }
}
