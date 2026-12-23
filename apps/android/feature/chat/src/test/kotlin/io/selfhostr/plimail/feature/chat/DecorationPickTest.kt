package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.designsystem.DECORATION_IDS
import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private fun who(id: String, name: String, decoration: String?, photo: String? = null) =
    ChatMember(id = id, username = name.lowercase(), displayName = name, photoUrl = photo, decoration = decoration)

class DecorationPickTest {
    private val lea = who(LEA, "Léa", "or", "/api/chat/photos/$LEA?v=1")
    private val omar = who(OMAR, "Omar", "argent")

    @Test
    fun `the cells follow the order of the server and leave out an id the app does not know`() {
        val cells = decorationCells(listOf("or", "mystere", "cuivre", "or"), null, ME, emptyList(), emptySet())
        assertEquals(listOf("or", "cuivre"), cells.map { it.id })
        assertTrue(cells.all { it is DecorationCell.Free })
        assertEquals(DECORATION_IDS.size, decorationCells(DECORATION_IDS, null, ME, emptyList(), emptySet()).size)
    }

    @Test
    fun `mine is marked, a known wearer is shown, an unknown one is only taken`() {
        val cells = decorationCells(listOf("cuivre", "argent", "or", "diamant"), "cuivre", ME, listOf(lea, omar), setOf("diamant", "or"))
        assertEquals(DecorationCell.Mine("cuivre"), cells[0])
        assertEquals(DecorationCell.Taken("argent", DecorationHolder(OMAR, "Omar", null)), cells[1])
        assertEquals(DecorationCell.Taken("or", DecorationHolder(LEA, "Léa", "/api/chat/photos/$LEA?v=1")), cells[2])
        assertEquals(DecorationCell.Taken("diamant", null), cells[3])
    }

    @Test
    fun `my own decoration is never taken, even when the lists still say so`() {
        val me = who(ME, "Moi", "or")
        val cells = decorationCells(listOf("or"), "or", ME, listOf(me), setOf("or"))
        assertEquals(DecorationCell.Mine("or"), cells.single())
        // The wearer found in the members is me and is not another holder.
        assertEquals(DecorationCell.Free("or"), decorationCells(listOf("or"), null, ME, listOf(me), emptySet()).single())
    }

    @Test
    fun `the 409 body says who took it, or nobody the caller knows`() {
        assertEquals(DecorationWear.Taken(LEA), parseDecorationTaken("""{"error":"x","code":"decoration_taken","takenBy":{"userId":"$LEA"}}"""))
        assertEquals(DecorationWear.Taken(null), parseDecorationTaken("""{"error":"x","code":"decoration_taken","takenBy":null}"""))
        assertNull(parseDecorationTaken("""{"error":"x","code":"other"}"""))
        assertNull(parseDecorationTaken("not json"))
        assertNull(parseDecorationTaken(null))
    }

    @Test
    fun `the name of who took it comes from the members`() {
        assertEquals("Léa", takenByName(LEA, listOf(lea, omar)))
        assertNull(takenByName(null, listOf(lea)))
        assertNull(takenByName("inconnu", listOf(lea)))
    }
}

class DecorationPickViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val vm = MyProfileViewModel(ChatRepository(mock.api<ChatApi>()), mock.api<AuthApi>(), FakeFiles(), NoMedia)

    private val authMe = """{"user":{"id":"$ME","username":"noe","displayName":"Noé","avatar":null,"isAdmin":false,"totpEnabled":false,
       "hasPassword":true,"hasLockPin":false,"lockPinLength":null,"locked":false}}"""
    private val meWith = """{"org":{"id":"o1","name":"Atelier Lac"},"role":"member","userId":"$ME",
      "features":{"gifs":false,"maxAttachmentBytes":26214400,"decorations":{"version":"v1","available":["cuivre","argent","or","diamant"]}},"unreadTotal":0}"""

    @AfterEach
    fun close() = mock.close()

    private fun members(mine: String?, leaOr: Boolean = true) = """{"members":[
        ${member(ME, "Noé", "noe", extra = "\"decoration\":${mine?.let { "\"$it\"" } ?: "null"},")},
        ${member(LEA, "Léa", "lea", extra = "\"decoration\":${if (leaOr) "\"or\"" else "null"},")}]}"""

    private val directory = """{"version":"v1","entries":[{"userId":"$LEA","address":null,"decoration":"or"}],"taken":["or","diamant"]}"""

    private suspend fun open(mine: String? = "cuivre") {
        routes.on("GET /api/chat/me", 200, meWith)
        routes.on("GET /api/auth/me", 200, authMe)
        routes.on("GET /api/chat/profiles", 200, """{"profiles":[{"userId":"$ME","photoUrl":null,"decoration":${mine?.let { "\"$it\"" } ?: "null"}}]}""")
        routes.on("GET /api/chat/presence/settings", 200, """{"status":null,"calendarDnd":true}""")
        routes.on("GET /api/chat/members", 200, members(mine))
        routes.on("GET /api/chat/decorations/directory", 200, directory)
        vm.refresh()
        vm.state.until { it.mine.userId == ME }
    }

    @Test
    fun `a server without decorations has no entry at all`() = runTest {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("GET /api/auth/me", 200, authMe)
        vm.refresh()
        assertNull(vm.state.until { it.loaded }.decorations)
        routes.reset("GET /api/chat/me")
        routes.on("GET /api/chat/me", 200, """{"org":{"id":"o1","name":"A"},"role":"member","userId":"$ME","features":{"decorations":null}}""")
        vm.refresh()
        assertNull(vm.state.until { it.loaded }.decorations)
    }

    @Test
    fun `the picker offers the server's decorations and my own one is read from my profile`() = runTest {
        open("cuivre")
        val s = vm.state.value
        assertEquals(listOf("cuivre", "argent", "or", "diamant"), s.decorations?.available)
        assertEquals("cuivre", s.mine.decoration)
    }

    @Test
    fun `opening the picker reads who wears what`() = runTest {
        open("cuivre")
        vm.openDecorations()
        val s = vm.state.until { it.decorations?.members?.isNotEmpty() == true && it.decorations.taken.isNotEmpty() }
        assertEquals(setOf("or", "diamant"), s.decorations?.taken)
        val cells = decorationCells(s.decorations!!.available, s.mine.decoration, s.mine.userId, s.decorations.members, s.decorations.taken)
        assertEquals(DecorationCell.Mine("cuivre"), cells[0])
        assertEquals(DecorationCell.Free("argent"), cells[1])
        assertEquals("Léa", (cells[2] as DecorationCell.Taken).holder?.name)
        assertEquals(DecorationCell.Taken("diamant", null), cells[3])
    }

    @Test
    fun `wearing one sends it and shows it at once, none is null on the wire`() = runTest {
        open("cuivre")
        routes.on("PUT /api/chat/profile/decoration", 200, """{"decoration":"argent"}""")
        routes.reset("GET /api/chat/members")
        routes.on("GET /api/chat/members", 200, members("argent"))
        vm.wearDecoration("argent")
        val s = vm.state.until { it.mine.decoration == "argent" && it.decorations?.busy == false }
        assertEquals("""{"decoration":"argent"}""", routes.calls("PUT /api/chat/profile/decoration").single().body.readUtf8())
        assertNull(s.decorations?.notice)

        routes.reset("PUT /api/chat/profile/decoration")
        routes.reset("GET /api/chat/members")
        routes.on("GET /api/chat/members", 200, members(null))
        routes.on("PUT /api/chat/profile/decoration", 200, """{"decoration":null}""")
        vm.wearDecoration(null)
        vm.state.until { it.mine.decoration == null && it.decorations?.busy == false }
        assertEquals("""{"decoration":null}""", routes.calls("PUT /api/chat/profile/decoration").last().body.readUtf8())
    }

    @Test
    fun `a decoration taken meanwhile keeps the worn one, refreshes the lists and names who took it`() = runTest {
        open("cuivre")
        routes.on("PUT /api/chat/profile/decoration", 409, """{"error":"taken","code":"decoration_taken","takenBy":{"userId":"$LEA"}}""")
        vm.wearDecoration("or")
        val s = vm.state.until { it.decorations?.notice != null && it.decorations.busy.not() }
        assertEquals(DecorationNotice.JustTaken("Léa"), s.decorations?.notice)
        assertEquals("cuivre", s.mine.decoration)
        assertTrue(routes.calls("GET /api/chat/members").isNotEmpty())
        vm.dismissDecorationNotice()
        assertNull(vm.state.value.decorations?.notice)
    }

    @Test
    fun `a taken one with nobody known says someone else`() = runTest {
        open("cuivre")
        routes.on("PUT /api/chat/profile/decoration", 409, """{"error":"taken","code":"decoration_taken","takenBy":null}""")
        vm.wearDecoration("diamant")
        val s = vm.state.until { it.decorations?.notice != null }
        assertEquals(DecorationNotice.JustTaken(null), s.decorations?.notice)
    }

    @Test
    fun `404 decorations_unavailable removes the entry, another failure says so and keeps it`() = runTest {
        open("cuivre")
        routes.on("PUT /api/chat/profile/decoration", 500, """{"error":"boom"}""")
        vm.wearDecoration("argent")
        val failed = vm.state.until { it.decorations?.notice == DecorationNotice.Failed }
        assertEquals("cuivre", failed.mine.decoration)
        assertNotNull(failed.decorations)

        routes.reset("PUT /api/chat/profile/decoration")
        routes.on("PUT /api/chat/profile/decoration", 404, """{"error":"Not found","code":"decorations_unavailable"}""")
        vm.wearDecoration("argent")
        assertNull(vm.state.until { it.decorations == null }.decorations)
    }

    @Test
    fun `wearing the decoration already worn sends nothing`() = runTest {
        open("cuivre")
        vm.wearDecoration("cuivre")
        assertTrue(routes.calls("PUT /api/chat/profile/decoration").isEmpty())
    }

    @Test
    fun `a refusal puts the worn one back after showing the choice at once`() = runTest {
        open("cuivre")
        routes.on("PUT /api/chat/profile/decoration", 409, """{"error":"taken","code":"decoration_taken","takenBy":null}""")
        vm.wearDecoration("argent")
        vm.state.until { it.decorations?.notice != null }
        assertEquals("cuivre", vm.state.value.mine.decoration)
    }
}
