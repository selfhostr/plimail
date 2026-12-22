package io.selfhostr.plimail.feature.rooms

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

/** Creating, editing and deleting a room: what the dialog checks, and what it sends. */
class RoomEditViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val api = FakeRoomsApi()
    private val members = listOf(RoomMember("u1", "ada", "Ada"), RoomMember("u2", "bob", null), RoomMember("u3", "cy", "Cyrille"))

    private fun create() = RoomEditViewModel(SavedStateHandle(mapOf("roomId" to null)), RoomsRepository(api))
    private fun edit(id: String = "r1") = RoomEditViewModel(SavedStateHandle(mapOf("roomId" to id)), RoomsRepository(api))

    @Test
    fun `a new room needs a name, and a limit of 2 to 50 or none`() {
        api.members = ok(MembersResponse(members))
        val vm = create()
        assertFalse(vm.state.value.loading)
        assertFalse(vm.state.value.canSave)
        vm.onName("   ")
        assertFalse(vm.state.value.canSave)
        vm.onName("Atelier")
        assertTrue(vm.state.value.canSave)
        vm.onLimit("1")
        assertTrue(vm.state.value.limitInvalid)
        assertFalse(vm.state.value.canSave)
        vm.onLimit("51")
        assertTrue(vm.state.value.limitInvalid)
        vm.onLimit("2")
        assertTrue(vm.state.value.canSave)
        vm.onLimit("50")
        assertTrue(vm.state.value.canSave)
        vm.onLimit("")
        assertNull(vm.state.value.limit)
        assertTrue(vm.state.value.canSave)
        vm.onName("x".repeat(ROOM_NAME_MAX + 1))
        assertFalse(vm.state.value.canSave)
    }

    @Test
    fun `saving a new room for everyone sends no members`() {
        val vm = create()
        vm.onName("  Atelier ")
        vm.onLimit("4")
        vm.save()
        assertEquals(CreateRoomBody("Atelier", "org", null, 4), api.createBody)
        assertTrue(vm.state.value.done)
    }

    @Test
    fun `a members room sends the people picked`() {
        api.members = ok(MembersResponse(members))
        val vm = create()
        vm.onName("Direction")
        vm.onAccess(RoomAccess.Hidden)
        vm.toggle(members[0])
        vm.toggle(members[2])
        vm.toggle(members[0])
        vm.save()
        assertEquals(CreateRoomBody("Direction", "hidden", listOf("u3"), null), api.createBody)
    }

    @Test
    fun `the member picker is searched by name and username, without accents or case`() {
        api.members = ok(MembersResponse(members + RoomMember("u4", "eve", "Ève")))
        val vm = create()
        vm.onQuery("cyr")
        assertEquals(listOf("u3"), vm.state.value.shown.map { it.id })
        vm.onQuery("EVE")
        assertEquals(listOf("u4"), vm.state.value.shown.map { it.id })
        vm.onQuery("bob")
        assertEquals(listOf("u2"), vm.state.value.shown.map { it.id })
    }

    @Test
    fun `a name already taken, and too many rooms, say so`() {
        val vm = create()
        vm.onName("Atelier")
        api.create = failure(409, "chat_room_exists")
        vm.save()
        assertEquals(RoomError.Exists, vm.state.value.error)
        assertFalse(vm.state.value.done)
        assertFalse(vm.state.value.saving)
        api.create = failure(409, "chat_room_limit")
        vm.save()
        assertEquals(RoomError.TooMany, vm.state.value.error)
        api.create = failure(500, "oops")
        vm.save()
        assertEquals(RoomError.Save, vm.state.value.error)
    }

    @Test
    fun `editing loads the room and sends all of it, a cleared limit as null`() {
        api.members = ok(MembersResponse(members))
        api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", "members", 4, "u1", true, true, listOf("u1", "u2")))))
        val vm = edit()
        val s = vm.state.value
        assertEquals("Atelier", s.name)
        assertEquals(RoomAccess.Members, s.access)
        assertEquals("4", s.limitText)
        assertEquals(setOf("u1", "u2"), s.picked)
        assertTrue(s.editing)

        vm.onName("Atelier 2")
        vm.onLimit("")
        vm.save()
        val body = api.updateBody!!
        assertEquals("Atelier 2", body["name"]!!.jsonPrimitive.content)
        assertEquals("members", body["access"]!!.jsonPrimitive.content)
        assertEquals(JsonNull, body["limit"])
        assertEquals(JsonArray(listOf(JsonPrimitive("u1"), JsonPrimitive("u2"))), body["memberIds"])
        assertTrue(vm.state.value.done)
    }

    @Test
    fun `an organisation room is saved without members, with its limit`() {
        api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", "members", null, "u1", true, true, listOf("u1")))))
        val vm = edit()
        vm.onAccess(RoomAccess.Org)
        vm.onLimit("12")
        vm.save()
        val body = api.updateBody!!
        assertEquals("org", body["access"]!!.jsonPrimitive.content)
        assertEquals(12, body["limit"]!!.jsonPrimitive.int)
        assertFalse(body.containsKey("memberIds"))
    }

    @Test
    fun `someone who may not manage the room cannot save it`() {
        api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, canManage = false))))
        val vm = edit()
        assertEquals(RoomError.ManagerRequired, vm.state.value.error)
        assertFalse(vm.state.value.canSave)
    }

    @Test
    fun `a room that is gone, a read that fails`() {
        val gone = edit("nope")
        assertEquals(RoomError.Gone, gone.state.value.error)
        api.rooms = failure(500, "x")
        assertEquals(RoomError.Load, edit().state.value.error)
    }

    @Test
    fun `deleting the room closes the dialog, a refusal says why`() {
        api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier", canJoin = true, canManage = true))))
        val vm = edit()
        api.delete = failure(403, "chat_room_manager_required")
        vm.delete()
        assertEquals(RoomError.ManagerRequired, vm.state.value.error)
        api.delete = ok(OkResponse())
        vm.delete()
        assertTrue(vm.state.value.done)
        assertTrue("delete:r1" in api.sent)
    }
}
