package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.network.PlimailHttp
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

/** Hiding a voice room (chat.setRoomSettings) and the user's own order of the rooms (`chatOrder.rooms`). */
class RoomsHideTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val api = FakeRoomsApi()
    private val scope = TestScope(UnconfinedTestDispatcher())
    private val json = PlimailHttp.json

    private fun viewModel(): RoomsViewModel {
        val repository = RoomsRepository(api)
        val manager = CallManager(repository, noTicks, RoomEngineFactory { FakeRoomEngine() }, FakeHost(), MutableStateFlow<AuthState>(AuthState.SignedOut), MutableStateFlow(true), scope.backgroundScope)
        return RoomsViewModel(repository, noTicks, manager)
    }

    private fun room(id: String, hidden: Boolean = false, manage: Boolean = false) = ChatRoom(id, id, canJoin = true, canManage = manage, hidden = hidden)

    @Test
    fun `the menu of a row is one, manage actions only when allowed, hide for everyone`() {
        assertEquals(listOf(listOf(RoomMenu.Item.Hide)), RoomMenu.sectionsOf(false))
        assertEquals(listOf(listOf(RoomMenu.Item.Edit), listOf(RoomMenu.Item.Delete), listOf(RoomMenu.Item.Hide)), RoomMenu.sectionsOf(true))
    }

    @Test
    fun `an older server without the field hides nothing`() {
        val rooms = json.decodeFromString<RoomsResponse>("""{"rooms":[{"id":"a","name":"A","access":"org","canJoin":true,"canManage":false}]}""").rooms
        assertFalse(rooms.single().hidden)
        assertEquals(listOf("a"), RoomsLists.shown(rooms, emptyList()).map { it.id })
        assertTrue(RoomsLists.hidden(rooms, emptyList()).isEmpty())
        assertTrue(json.decodeFromString<ChatRoom>("""{"id":"a","name":"A","hidden":true}""").hidden)
    }

    @Test
    fun `hidden rooms leave the list and keep their place in the order`() {
        val rooms = listOf(room("a"), room("b", hidden = true), room("c"))
        val order = listOf("c", "b", "a")
        assertEquals(listOf("c", "a"), RoomsLists.shown(rooms, order).map { it.id })
        assertEquals(listOf("b"), RoomsLists.hidden(rooms, order).map { it.id })
    }

    @Test
    fun `the order puts the absent ids at the end and skips the ones that are gone`() {
        val rooms = listOf(room("a"), room("b"), room("c"), room("d"))
        assertEquals(listOf("c", "a", "b", "d"), RoomsLists.ordered(rooms, listOf("c", "gone", "a")).map { it.id })
        assertEquals(listOf("a", "b", "c", "d"), RoomsLists.ordered(rooms, emptyList()).map { it.id })
    }

    @Test
    fun `chatOrder rooms reads ids only`() {
        fun parse(s: String) = RoomsLists.orderOf(json.parseToJsonElement(s))
        assertEquals(listOf("r1", "r2"), parse("""{"teams":["x"],"rooms":["r1","r2","r1",3,""]}"""))
        assertTrue(parse("""{"rooms":"x"}""").isEmpty())
        assertTrue(RoomsLists.orderOf(null).isEmpty())
    }

    @Test
    fun `the list reads the order and applies it`() {
        api.rooms = ok(RoomsResponse(listOf(room("a"), room("b"), room("c"))))
        api.preferences = ok(json.parseToJsonElement("""{"chatOrder":{"rooms":["c","a"]}}""") as kotlinx.serialization.json.JsonObject)
        val vm = viewModel()
        vm.refresh()
        assertEquals(listOf("c", "a", "b"), vm.state.value.shown.map { it.id })
        // Preferences that cannot be read: the rooms still come, in the server's order.
        api.preferences = failure(500, "x")
        vm.refresh()
        assertEquals(listOf("c", "a", "b"), vm.state.value.shown.map { it.id })
    }

    @Test
    fun `hiding shows at once and sends hidden true`() {
        api.rooms = ok(RoomsResponse(listOf(room("a"), room("b"))))
        val vm = viewModel()
        vm.refresh()
        vm.setHidden(vm.state.value.rooms[0], true)
        assertEquals(listOf("b"), vm.state.value.shown.map { it.id })
        assertEquals(listOf("a"), vm.state.value.hidden.map { it.id })
        assertEquals("a", api.settingsSent.single().first)
        assertEquals("""{"hidden":true}""", api.settingsSent.single().second.toString())
        assertNull(vm.state.value.notice)
    }

    @Test
    fun `a refusal puts the room back with a notice`() {
        api.rooms = ok(RoomsResponse(listOf(room("a"), room("b"))))
        val vm = viewModel()
        vm.refresh()
        api.settings = failure(404, "chat_not_found")
        vm.setHidden(vm.state.value.rooms[0], true)
        assertEquals(listOf("a", "b"), vm.state.value.shown.map { it.id })
        assertTrue(vm.state.value.notice != null)
        vm.dismissError()
        assertNull(vm.state.value.notice)
    }

    @Test
    fun `showing again sends hidden false and brings it back`() {
        api.rooms = ok(RoomsResponse(listOf(room("a", hidden = true), room("b"))))
        val vm = viewModel()
        vm.refresh()
        assertEquals(listOf("b"), vm.state.value.shown.map { it.id })
        vm.setHidden(vm.state.value.hidden.single(), false)
        assertEquals(listOf("a", "b"), vm.state.value.shown.map { it.id })
        assertEquals("""{"hidden":false}""", api.settingsSent.single().second.toString())
    }
}
