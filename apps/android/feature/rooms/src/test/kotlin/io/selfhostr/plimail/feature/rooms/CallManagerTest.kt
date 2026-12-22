package io.selfhostr.plimail.feature.rooms

import android.content.Intent
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.StoredSession
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException

/** The state machine of the call over a fake engine: every path of the brief that does not need Android. */
@OptIn(ExperimentalCoroutinesApi::class)
class CallManagerTest {
    private val session = AuthState.SignedIn(StoredSession("https://plimail.example.test", "plmd_x", "d1", "ada"))

    private class Rig(scope: TestScope, val auth: MutableStateFlow<AuthState>) {
        val api = FakeRoomsApi()
        val host = FakeHost()
        val online = MutableStateFlow(true)
        val engines = mutableListOf<FakeRoomEngine>()
        val manager = CallManager(
            RoomsRepository(api),
            noTicks,
            RoomEngineFactory { FakeRoomEngine().also { engines += it } },
            host,
            auth,
            online,
            scope.backgroundScope,
        )
        val engine get() = engines.last()
    }

    private fun TestScope.rig(): Rig = Rig(this, MutableStateFlow(session))

    private fun TestScope.joined(micAllowed: Boolean = true): Rig {
        val r = rig()
        r.manager.join("r1", "Atelier", micAllowed)
        runCurrent()
        return r
    }

    @Test
    fun `joining connects with the token the server gave, starts the service and is connected`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", micAllowed = true)
        assertEquals(CallPhase.Joining, r.manager.state.value.phase)
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        assertEquals(listOf("join:r1"), r.api.sent)
        assertTrue("connect:wss://rtc.example.test:jwt:true" in r.engine.calls)
        assertEquals(1, r.host.starts)
        assertEquals("Atelier", r.manager.state.value.roomName)
    }

    @Test
    fun `a join that the server refuses says why and starts nothing`() = runTest(StandardTestDispatcher()) {
        val cases = listOf(
            Triple(403, "chat_room_forbidden", CallProblem.Forbidden),
            Triple(409, "chat_room_full", CallProblem.Full),
            Triple(404, "chat_not_found", CallProblem.Gone),
            Triple(502, "chat_rooms_unreachable", CallProblem.Unreachable),
            Triple(404, "chat_rooms_unavailable", CallProblem.Unavailable),
            Triple(429, "rate_limited", CallProblem.Busy),
            Triple(400, "bad", CallProblem.Failed),
        )
        for ((status, code, problem) in cases) {
            val r = rig()
            r.api.join = failure(status, code)
            r.manager.join("r1", "Atelier", true)
            runCurrent()
            assertEquals(CallPhase.Failed, r.manager.state.value.phase, code)
            assertEquals(problem, r.manager.state.value.problem, code)
            assertTrue(r.engines.isEmpty())
            assertEquals(1, r.host.stops, "the service is stopped: $code")
        }
    }

    @Test
    fun `no network at join is the audio server being unreachable`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.api.join = ok(ChatRoomJoin("wss://x", "t", "u"))
        val failing = object : RoomsApi by r.api {
            override suspend fun join(id: String) = throw IOException("offline")
        }
        val manager = CallManager(RoomsRepository(failing), noTicks, RoomEngineFactory { FakeRoomEngine() }, FakeHost(), r.auth, r.online, backgroundScope)
        manager.join("r1", "Atelier", true)
        runCurrent()
        assertEquals(CallProblem.Unreachable, manager.state.value.problem)
    }

    @Test
    fun `the media server not answering fails the join`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        val first = FakeRoomEngine().apply { connectError = IOException("down") }
        val manager = CallManager(RoomsRepository(r.api), noTicks, RoomEngineFactory { first }, r.host, r.auth, r.online, backgroundScope)
        manager.join("r1", "Atelier", true)
        runCurrent()
        assertEquals(CallPhase.Failed, manager.state.value.phase)
        assertEquals(CallProblem.Unreachable, manager.state.value.problem)
        assertTrue("disconnect" in first.calls)
    }

    @Test
    fun `a refused microphone is listening only, and the notice says so`() = runTest(StandardTestDispatcher()) {
        val r = joined(micAllowed = false)
        val s = r.manager.state.value
        assertFalse(s.micAllowed)
        assertTrue(s.micMuted)
        assertTrue("connect:wss://rtc.example.test:jwt:false" in r.engine.calls)
        r.engine.emit(EngineEvent.Notice(CallNotice.MicDenied))
        runCurrent()
        assertEquals(CallNotice.MicDenied, r.manager.state.value.notice)
        // The microphone button does nothing until the system lets the app record.
        r.manager.toggleMic()
        runCurrent()
        assertFalse(r.engine.micOn)
        r.manager.micPermissionGranted()
        runCurrent()
        assertTrue(r.engine.micOn)
        assertFalse(r.manager.state.value.micMuted)
        assertNull(r.manager.state.value.notice)
        assertEquals(2, r.host.starts, "the service takes the microphone type once it may")
    }

    @Test
    fun `the microphone button opens and closes the microphone`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        assertTrue(r.engine.micOn)
        r.manager.toggleMic()
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
        r.manager.toggleMic()
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.micOn)
    }

    @Test
    fun `a microphone that does not open stays muted`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.engine.micOpens = false
        r.manager.toggleMic()
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
    }

    @Test
    fun `deafening closes the microphone too and undeafening gives it back`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleDeafen()
        runCurrent()
        assertTrue(r.manager.state.value.deafened)
        assertTrue(r.manager.state.value.micMuted)
        assertTrue(r.engine.isDeaf)
        assertFalse(r.engine.micOn)
        r.manager.toggleDeafen()
        runCurrent()
        assertFalse(r.manager.state.value.deafened)
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.micOn)
    }

    @Test
    fun `undeafening leaves a microphone that was off off`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.manager.toggleDeafen()
        r.manager.toggleDeafen()
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
    }

    @Test
    fun `the microphone button while deafened brings the sound back`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleDeafen()
        runCurrent()
        r.manager.toggleMic()
        runCurrent()
        assertFalse(r.manager.state.value.deafened)
        assertFalse(r.manager.state.value.micMuted)
    }

    @Test
    fun `a phone call takes the sound, the microphone closes and comes back with it`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.AudioFocus(lost = true))
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
        r.engine.emit(EngineEvent.AudioFocus(lost = false))
        runCurrent()
        assertFalse(r.manager.state.value.micMuted)
        assertTrue(r.engine.micOn)
    }

    @Test
    fun `a microphone the user had closed stays closed after a phone call`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.toggleMic()
        runCurrent()
        r.engine.emit(EngineEvent.AudioFocus(lost = true))
        r.engine.emit(EngineEvent.AudioFocus(lost = false))
        runCurrent()
        assertTrue(r.manager.state.value.micMuted)
        assertFalse(r.engine.micOn)
    }

    @Test
    fun `the people and the shares come from the engine`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val me = person("u1", "Ada", local = true)
        val bob = person("u2", "Bob", speaking = true, sharing = true)
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(me, bob), listOf(RoomShare("u2", "u2", "Bob", local = false)))))
        runCurrent()
        val s = r.manager.state.value
        assertEquals(listOf("u1", "u2"), s.people.map { it.identity })
        assertTrue(s.people[1].speaking)
        assertEquals(1, s.shares.size)
        assertFalse(s.sharing)
    }

    @Test
    fun `a volume is kept for one person`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.Snapshot(RoomSnapshot(listOf(person("u1", local = true), person("u2")))))
        runCurrent()
        r.manager.setVolume("u2", 0.25f)
        assertEquals(0.25f, r.engine.volumes["u2"])
        assertEquals(0.25f, r.manager.state.value.people.first { it.identity == "u2" }.volume)
        r.manager.setVolume("u2", 7f)
        assertEquals(1f, r.manager.state.value.people.first { it.identity == "u2" }.volume)
    }

    @Test
    fun `the engine losing the connection shows reconnecting, and getting it back shows connected`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.State(connected = false))
        runCurrent()
        assertEquals(CallPhase.Reconnecting, r.manager.state.value.phase)
        r.engine.emit(EngineEvent.State(connected = true))
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `a change from Wi-Fi to mobile data shows reconnecting while there is no network`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.online.value = false
        runCurrent()
        assertEquals(CallPhase.Reconnecting, r.manager.state.value.phase)
        r.online.value = true
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        assertEquals(0, r.host.stops, "the call is kept through it")
    }

    @Test
    fun `reconnecting stays while either the engine or the network is down`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.State(connected = false))
        r.online.value = false
        runCurrent()
        r.online.value = true
        runCurrent()
        assertEquals(CallPhase.Reconnecting, r.manager.state.value.phase)
    }

    @Test
    fun `being removed, the room deleted or the call lost ends it with the reason`() = runTest(StandardTestDispatcher()) {
        for (reason in listOf(CallProblem.Removed, CallProblem.Deleted, CallProblem.OtherDevice, CallProblem.Lost)) {
            val r = joined()
            r.engine.emit(EngineEvent.Closed(reason))
            runCurrent()
            assertEquals(CallPhase.Failed, r.manager.state.value.phase)
            assertEquals(reason, r.manager.state.value.problem)
            assertEquals(1, r.host.stops)
            assertTrue(r.manager.state.value.people.isEmpty())
        }
    }

    @Test
    fun `leaving disconnects, stops the service and goes back to idle`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.leave()
        assertEquals(CallPhase.Idle, r.manager.state.value.phase)
        assertTrue("disconnect" in r.engine.calls)
        assertEquals(1, r.host.stops)
        // A second leave is nothing.
        r.manager.leave()
        assertEquals(1, r.host.stops)
    }

    @Test
    fun `signing out leaves the call`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.auth.value = AuthState.SignedOut
        runCurrent()
        assertEquals(CallPhase.Idle, r.manager.state.value.phase)
        assertTrue("disconnect" in r.engine.calls)
        assertEquals(1, r.host.stops)
    }

    @Test
    fun `a session that cannot be read for now does not end a call that is already going`() = runTest(StandardTestDispatcher()) {
        // Unavailable is a keystore that is busy, not a sign-out: the session is still there.
        val r = joined()
        r.auth.value = AuthState.Unavailable
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `entering another room leaves the first`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        val first = r.engine
        r.manager.join("r2", "Compta", true)
        runCurrent()
        assertTrue("disconnect" in first.calls)
        assertEquals("r2", r.manager.state.value.roomId)
        assertEquals(2, r.engines.size)
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
    }

    @Test
    fun `joining the room already joined does nothing`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        assertEquals(1, r.engines.size)
        assertEquals(listOf("join:r1"), r.api.sent)
    }

    @Test
    fun `a join answered after the user left is dropped`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.manager.join("r1", "Atelier", true)
        r.manager.leave()
        runCurrent()
        assertTrue(r.engines.isEmpty())
        assertEquals(CallPhase.Idle, r.manager.state.value.phase)
    }

    @Test
    fun `a manager mutes and removes through the server`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.mute("u2")
        r.manager.remove("u3")
        runCurrent()
        assertEquals(listOf("join:r1", "mute:r1:u2", "remove:r1:u3"), r.api.sent)
        r.api.mute = failure(403, "chat_room_manager_required")
        r.manager.mute("u2")
        runCurrent()
        assertEquals(CallNotice.ActionFailed, r.manager.state.value.notice)
    }

    @Test
    fun `the room says whether the user manages it`() = runTest(StandardTestDispatcher()) {
        val r = rig()
        r.api.rooms = ok(RoomsResponse(listOf(ChatRoom("r1", "Atelier (renommé)", canJoin = true, canManage = true))))
        r.manager.join("r1", "Atelier", true)
        runCurrent()
        assertTrue(r.manager.state.value.canManage)
        assertEquals("Atelier (renommé)", r.manager.state.value.roomName)
    }

    @Test
    fun `sharing the screen goes through the engine and the system's stop ends it`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.manager.startShare(Intent())
        runCurrent()
        assertTrue(r.engine.sharing)
        assertTrue(r.manager.state.value.sharing)
        r.engine.emit(EngineEvent.ShareEnded)
        runCurrent()
        assertFalse(r.manager.state.value.sharing)
        assertFalse(r.engine.sharing)
        r.manager.shareDenied()
        assertEquals(CallNotice.ShareDenied, r.manager.state.value.notice)
    }

    @Test
    fun `the audio outputs are the engine's`() = runTest(StandardTestDispatcher()) {
        val r = joined()
        r.engine.emit(EngineEvent.Routes(listOf(AudioRoute(RouteKind.Earpiece, "Earpiece", true), AudioRoute(RouteKind.Speaker, "Speaker", false))))
        runCurrent()
        assertEquals(RouteKind.Earpiece, r.manager.state.value.route?.kind)
        r.manager.selectRoute(RouteKind.Speaker)
        assertEquals(RouteKind.Speaker, r.engine.route)
    }

    @Test
    fun `the app lock changes nothing to a call`() = runTest(StandardTestDispatcher()) {
        // The lock screen is drawn over the app by MainActivity; nothing in the call reads it (the manager has no lock input),
        // so a locked app keeps its microphone and its connection. A session that ends is a different thing: see above.
        val r = joined()
        runCurrent()
        assertEquals(CallPhase.Connected, r.manager.state.value.phase)
        assertEquals(0, r.host.stops)
    }
}
