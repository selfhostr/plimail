package io.selfhostr.plimail.feature.rooms

import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.ErrorPayload
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.network.bodyOrThrow
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

/** The shapes of packages/contract/src/api/chat-rooms.ts, read with the app's own Json. */
class RoomsDecodingTest {
    private val json = PlimailHttp.json

    private val rooms = """{"rooms":[
      {"id":"6f1b0c1e-3a2d-4b5c-8d9e-0a1b2c3d4e5f","name":"Atelier","access":"org","limit":null,"createdBy":"u1","canJoin":true,"canManage":true,"memberIds":[],
       "participants":[
         {"identity":"u1","kind":"member","userId":"u1","name":"Ada","joinedAt":"2026-12-22T09:00:00.000Z","muted":false,"sharingScreen":true},
         {"identity":"bot:7","kind":"bot","userId":null,"name":"DJ","joinedAt":"2026-12-22T09:01:00.000Z","muted":true,"sharingScreen":false}]},
      {"id":"r2","name":"Direction","access":"members","limit":4,"createdBy":null,"canJoin":false,"canManage":false,"memberIds":[],"participants":[]},
      {"id":"r3","name":"Nouveau","access":"a-future-access","canJoin":true,"canManage":false,"someNewField":1}]}"""

    @Test
    fun `chat rooms decodes the participants, the limit and the lock`() {
        val list = json.decodeFromString<RoomsResponse>(rooms).rooms
        assertEquals(3, list.size)
        val atelier = list[0]
        assertEquals(RoomAccess.Org, atelier.accessKind)
        assertNull(atelier.limit)
        assertEquals(ROOM_LIMIT_MAX, atelier.capacity)
        assertTrue(atelier.canManage)
        assertEquals(2, atelier.participants.size)
        assertTrue(atelier.participants[0].sharingScreen)
        assertEquals("bot", atelier.participants[1].kind)
        assertNull(atelier.participants[1].userId)
        assertTrue(atelier.participants[1].muted)

        val direction = list[1]
        assertEquals(RoomAccess.Members, direction.accessKind)
        assertEquals(4, direction.capacity)
        assertTrue(direction.locked)
        assertNull(direction.createdBy)
        assertTrue(direction.participants.isEmpty())
    }

    @Test
    fun `an access the app does not know reads as the strictest it knows, and unknown keys are fine`() {
        val room = json.decodeFromString<RoomsResponse>(rooms).rooms[2]
        assertEquals(RoomAccess.Members, room.accessKind)
        assertFalse(room.locked)
        assertTrue(room.memberIds.isEmpty())
    }

    @Test
    fun `a join answer`() {
        val join = json.decodeFromString<ChatRoomJoin>("""{"url":"wss://rtc.example.com","token":"jwt","identity":"u1"}""")
        assertEquals("wss://rtc.example.com", join.url)
        assertEquals("u1", join.identity)
    }

    @Test
    fun `a member of the organisation`() {
        val members = json.decodeFromString<MembersResponse>("""{"members":[{"id":"u1","username":"ada","displayName":"Ada L.","role":"member","online":true},{"id":"u2","username":"bob"}]}""").members
        assertEquals("Ada L.", members[0].label)
        assertEquals("bob", members[1].label)
    }

    @Test
    fun `the bodies sent have the contract's names`() {
        val body = PlimailHttp.requestJson.encodeToString(CreateRoomBody.serializer(), CreateRoomBody("Atelier", "members", listOf("u1"), 4))
        assertEquals("""{"name":"Atelier","access":"members","memberIds":["u1"],"limit":4}""", body)
        // An organisation room sends no member list, and no limit is left out (the server reads it as none).
        val org = PlimailHttp.requestJson.encodeToString(CreateRoomBody.serializer(), CreateRoomBody("Atelier", "org", null, null))
        assertEquals("""{"name":"Atelier","access":"org"}""", org)
    }

    @Test
    fun `an error body is read for its code`() {
        val e = runCatching { failure<RoomsResponse>(409, "chat_room_full").bodyOrThrow() }.exceptionOrNull()
        assertTrue(e is ApiException)
        assertEquals(CallProblem.Full, e!!.toCallProblem())
        assertEquals(RoomError.Exists, ApiException(409, ErrorPayload("x", "chat_room_exists")).toRoomError(RoomError.Save))
        assertEquals(RoomError.TooMany, ApiException(409, ErrorPayload("x", "chat_room_limit")).toRoomError(RoomError.Save))
        assertEquals(RoomError.ManagerRequired, ApiException(403, ErrorPayload("x", "chat_room_manager_required")).toRoomError(RoomError.Save))
        assertEquals(RoomError.Save, ApiException(500, null).toRoomError(RoomError.Save))
        assertEquals(RoomError.Network, java.io.IOException().toRoomError(RoomError.Save))
    }
}
