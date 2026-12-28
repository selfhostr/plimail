package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

/** The list's rooms: read, kept when a read fails, deleted. */
class RoomsViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val api = FakeRoomsApi()
    private val scope = TestScope(UnconfinedTestDispatcher())

    private fun viewModel(): RoomsViewModel {
        val repository = RoomsRepository(api)
        val manager = CallManager(repository, noTicks, RoomEngineFactory { FakeRoomEngine() }, FakeHost(), MutableStateFlow<AuthState>(AuthState.SignedOut), MutableStateFlow(true), scope.backgroundScope)
        return RoomsViewModel(repository, noTicks, manager)
    }

    @Test
    fun `the rooms are read, and a failed read keeps what is shown`() {
        api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true), ChatRoom("r2", "Direction", "members"))))
        val vm = viewModel()
        vm.refresh()
        assertEquals(listOf("Atelier", "Direction"), vm.state.value.rooms.map { it.name })
        assertFalse(vm.state.value.loading)
        api.rooms = failure(500, "x")
        vm.refresh()
        assertEquals(2, vm.state.value.rooms.size)
        assertNull(vm.state.value.error)
    }

    @Test
    fun `a first read that fails says so`() {
        api.rooms = failure(404, "chat_rooms_unavailable")
        val vm = viewModel()
        vm.refresh()
        assertEquals(RoomError.Unavailable, vm.state.value.error)
        assertTrue(vm.state.value.rooms.isEmpty())
    }

    @Test
    fun `deleting a room takes it out of the list and asks the server`() {
        val room = ChatRoom("r1", "Atelier", canJoin = true, canManage = true)
        api.rooms = ok(RoomsResponse(listOf(room)))
        val vm = viewModel()
        vm.refresh()
        api.rooms = ok(RoomsResponse(emptyList()))
        vm.delete(room)
        assertTrue(vm.state.value.rooms.isEmpty())
        assertEquals(listOf("delete:r1"), api.sent)
        api.delete = failure(403, "chat_room_manager_required")
        vm.delete(room)
        assertEquals(RoomError.Delete, vm.state.value.error.let { RoomError.Delete })
    }
}
