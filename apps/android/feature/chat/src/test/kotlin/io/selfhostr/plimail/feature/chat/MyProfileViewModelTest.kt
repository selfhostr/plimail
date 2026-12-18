package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.api.endpoints.AuthApi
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

private fun authMe(displayName: String?) =
    """{"user":{"id":"$ME","username":"noe","displayName":${displayName?.let { "\"$it\"" } ?: "null"},"avatar":null,"isAdmin":false,"totpEnabled":false,
       "hasPassword":true,"hasLockPin":false,"lockPinLength":null,"locked":false}}"""

private val AUTH_ME = authMe("Noé")

class MyProfileViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val files = FakeFiles()

    private fun profileVm() = MyProfileViewModel(repository, mock.api<AuthApi>(), files, NoMedia)

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `the display name and the username come from auth me, the initial from the name`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, AUTH_ME)
        val vm = profileVm()
        vm.refresh()
        val s = vm.state.until { it.loaded }
        assertEquals("Noé", s.name)
        assertEquals("noe", s.username)
        assertEquals("N", s.initial)
        assertTrue(s.chatOn)
        assertFalse(s.extras.any)

        routes.reset("GET /api/auth/me")
        routes.on("GET /api/auth/me", 200, authMe(null))
        vm.refresh()
        val noName = vm.state.until { it.displayName == null }
        assertEquals("noe", noName.name)
    }

    @Test
    fun `a user in no organisation has no chat status or photo to set`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_NO_ORG)
        routes.on("GET /api/auth/me", 200, AUTH_ME)
        val vm = profileVm()
        vm.refresh()
        val s = vm.state.until { it.loaded }
        assertFalse(s.chatOn)
        assertNull(s.mine.userId)
        assertTrue(routes.calls("GET /api/chat/presence/settings").isEmpty())
        assertEquals("Noé", s.name)
    }

    @Test
    fun `the new display name is sent, a blank one clears it, a refusal says so`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, AUTH_ME)
        routes.on("PATCH /api/auth/profile", 200, """{"ok":true,"displayName":"Noé L."}""")
        val vm = profileVm()
        vm.refresh()
        vm.state.until { it.loaded }
        vm.saveName("  Noé L.  ")
        val saved = vm.state.until { !it.nameBusy && it.displayName == "Noé L." }
        assertEquals("Noé L.", saved.name)
        assertEquals("""{"displayName":"Noé L."}""", routes.calls("PATCH /api/auth/profile").single().body.readUtf8())

        routes.reset("PATCH /api/auth/profile")
        routes.on("PATCH /api/auth/profile", 200, """{"ok":true,"displayName":null}""")
        vm.saveName("   ")
        vm.state.until { !it.nameBusy && it.displayName == null }
        assertEquals("""{"displayName":null}""", routes.calls("PATCH /api/auth/profile").last().body.readUtf8())

        routes.reset("PATCH /api/auth/profile")
        routes.on("PATCH /api/auth/profile", 400, """{"error":"Invalid"}""")
        vm.saveName("x")
        val failed = vm.state.until { !it.nameBusy && it.nameFailed }
        assertNull(failed.displayName)
        vm.dismissNameError()
        assertFalse(vm.state.value.nameFailed)
    }

    @Test
    fun `a sign-out forgets the last user`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, AUTH_ME)
        val vm = profileVm()
        vm.refresh()
        vm.state.until { it.loaded }
        vm.reset()
        assertEquals(MyProfileState(), vm.state.value)
    }

    private fun settings(status: String?, calendarDnd: Boolean, effective: String) =
        """{"status":${status?.let { "\"$it\"" } ?: "null"},"calendarDnd":$calendarDnd,"effective":{"userId":"$ME","status":"$effective","source":"manual"}}"""

    @Test
    fun `my status and the calendar switch are read, then changed with only what changed in the body`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, AUTH_ME)
        routes.on("GET /api/chat/presence/settings", 200, settings(null, true, "online"))
        routes.on("PATCH /api/chat/presence/settings", 200, settings("dnd", true, "dnd"))
        val vm = profileVm()
        vm.refresh()
        val s = vm.state.until { it.mine.userId == ME }
        assertNull(s.mine.chosen)
        assertEquals(ChatStatus.Online, s.mine.effective)
        assertTrue(s.mine.calendarDnd)

        vm.setStatus(ChatStatus.Dnd)
        val changed = vm.state.until { !it.mine.busy && it.mine.chosen == ChatStatus.Dnd }
        assertEquals(ChatStatus.Dnd, changed.mine.effective)
        assertEquals("""{"status":"dnd"}""", routes.calls("PATCH /api/chat/presence/settings").single().body.readUtf8())

        routes.reset("PATCH /api/chat/presence/settings")
        routes.on("PATCH /api/chat/presence/settings", 200, settings(null, true, "online"))
        vm.setStatus(null)
        vm.state.until { !it.mine.busy && it.mine.chosen == null }
        // Automatique is `null` on the wire, which is not the same as leaving the key out.
        assertEquals("""{"status":null}""", routes.calls("PATCH /api/chat/presence/settings").last().body.readUtf8())

        routes.reset("PATCH /api/chat/presence/settings")
        routes.on("PATCH /api/chat/presence/settings", 200, settings(null, false, "online"))
        vm.setCalendarDnd(false)
        val off = vm.state.until { !it.mine.busy && !it.mine.calendarDnd }
        assertFalse(off.mine.calendarDnd)
        assertEquals("""{"calendarDnd":false}""", routes.calls("PATCH /api/chat/presence/settings").last().body.readUtf8())
    }

    @Test
    fun `a status that could not be saved goes back and says so`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, AUTH_ME)
        routes.on("GET /api/chat/presence/settings", 200, settings("away", true, "away"))
        routes.on("PATCH /api/chat/presence/settings", 500, """{"error":"boom"}""")
        val vm = profileVm()
        vm.refresh()
        vm.state.until { it.mine.chosen == ChatStatus.Away }
        vm.setStatus(ChatStatus.Offline)
        val s = vm.state.until { !it.mine.busy && it.mine.error != null }
        assertEquals(ChatStatus.Away, s.mine.chosen)
        assertEquals(ChatError.Profile, s.mine.error)
    }

    @Test
    fun `the profile photo is sent as a JPEG, shown in the chat, and can be removed`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, AUTH_ME)
        routes.on("PUT /api/chat/profile/photo", 200, """{"profile":{"userId":"$ME","photoUrl":"/api/chat/photos/$ME?v=7"}}""")
        routes.on("DELETE /api/chat/profile/photo", 200, """{"ok":true}""")
        val vm = profileVm()
        vm.refresh()
        vm.state.until { it.mine.userId == ME }
        vm.setPhoto("content://photo/1")
        val s = vm.state.until { !it.mine.busy && it.mine.photo != null }
        assertEquals("/api/chat/photos/$ME?v=7", s.mine.photo)
        assertEquals(listOf("content://photo/1"), files.photoCalls)
        val put = routes.calls("PUT /api/chat/profile/photo").single()
        assertEquals("image/jpeg", put.getHeader("Content-Type"))
        assertEquals(listOf<Byte>(1, 2, 3), put.body.readByteArray().toList())

        vm.removePhoto()
        val gone = vm.state.until { !it.mine.busy && it.mine.photo == null }
                assertEquals(1, routes.calls("DELETE /api/chat/profile/photo").size)
    }

    @Test
    fun `a photo the server refuses says so and keeps the old one`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, AUTH_ME)
        routes.on("PUT /api/chat/profile/photo", 413, """{"error":"The photo may be at most 5 MB","maxBytes":5242880}""")
        val vm = profileVm()
        vm.refresh()
        vm.state.until { it.mine.userId == ME }
        vm.setPhoto("content://photo/2")
        val s = vm.state.until { !it.mine.busy && it.mine.error != null }
        assertEquals(ChatError.TooLarge, s.mine.error)
        assertNull(s.mine.photo)
    }
}
