package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.ui.ChatFocus
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

private fun card(
    id: String = "p1",
    url: String = "https://example.org/a",
    title: String = "A page",
    image: String? = null,
    extra: String = "",
) = """{"id":"$id","url":"$url","siteName":"Example","title":"$title","description":"About it","video":false,"image":${image ?: "null"}$extra}"""

private fun picture(src: String = "/api/chat/conversations/$TEAM/messages/m9/previews/p1/image", w: Int = 1200, h: Int = 630, large: Boolean = true) =
    """{"src":"$src","width":$w,"height":$h,"large":$large}"""

private fun withPreviews(json: String, previews: String) = json.replace(""""gifs":[]""", """"gifs":[],"previews":$previews""")

class ChatLinkPreviewsDecodingTest {
    private val json = PlimailHttp.json
    private fun read(previews: String?): ChatMessage {
        val base = message("m9", 9, ME, "Noé", "see https://example.org/a")
        return json.decodeFromString<ChatMessage>(if (previews == null) base else withPreviews(base, previews))
    }

    @Test
    fun `an absent field, null, or something that is not a list is no card and no error`() {
        assertTrue(read(null).previews.isEmpty())
        assertTrue(read("null").previews.isEmpty())
        assertTrue(read("{}").previews.isEmpty())
        assertTrue(read("\"x\"").previews.isEmpty())
        assertTrue(read("[]").previews.isEmpty())
    }

    @Test
    fun `a card is read with its picture, plain texts kept as text`() {
        val p = read("[${card(title = "<b>Hi</b> &amp; **x**", image = picture())}]").previews.single()
        assertEquals("<b>Hi</b> &amp; **x**", p.title)
        assertEquals("Example", p.siteName)
        assertEquals("About it", p.description)
        assertEquals(ChatPreviewImage("/api/chat/conversations/$TEAM/messages/m9/previews/p1/image", 1200, 630, true), p.image)
        assertEquals("Example, <b>Hi</b> &amp; **x**", p.spoken)
    }

    @Test
    fun `a malformed entry is dropped alone, the others and the message stay`() {
        val m = read(
            """[1,"x",null,{},{"id":"a"},{"id":"b","url":"https://e.org/","title":5},{"id":"","url":"https://e.org/","title":"t"},
            {"id":"c","url":"https://e.org/","title":"   "},${card(id = "ok")}]""",
        )
        assertEquals(listOf("ok"), m.previews.map { it.id })
        assertEquals("see https://example.org/a", m.text)
    }

    @Test
    fun `only http and https open`() {
        for (bad in listOf("javascript:alert(1)", "intent://x#Intent;end", "file:///etc/passwd", "ftp://e.org/a", "content://x/y", "mailto:a@b.c", "//e.org/a", "https://", "not a url", "/api/x")) {
            assertTrue(read("[${card(url = bad)}]").previews.isEmpty(), bad)
        }
        assertEquals(2, read("""[${card(id = "a", url = "http://e.org/a")},${card(id = "b", url = "HTTPS://e.org/b?x=1#f")}]""").previews.size)
        assertFalse(ChatLinkPreviewRules.opens("https://e.org/" + "a".repeat(2000)))
    }

    @Test
    fun `the picture comes from this instance only, else the card has none`() {
        for (src in listOf("https://evil.example/p.png", "//evil.example/p.png", "http://x/y", "relative/path", "/a/https://b", "\\\\\\\\evil\\\\p", "")) {
            val p = read("[${card(image = picture(src = src))}]").previews.single()
            assertNull(p.image, src)
        }
        // Unusable sizes, a missing key or a wrong type also leave the card without a picture, never without the card.
        for (image in listOf(picture(w = 0), picture(h = -3), """{"src":"/api/p"}""", """{"src":"/api/p","width":"10","height":10}""", "5", "\"x\"")) {
            assertNull(read("[${card(image = image)}]").previews.single().image, image)
        }
        assertEquals("/api/p", read("""[${card(image = """{"src":"/api/p","width":10,"height":10}""")}]""").previews.single().image?.src)
    }

    @Test
    fun `texts are trimmed and an empty description is none`() {
        val p = read("""[{"id":"p","url":"https://e.org/","title":"  T  ","siteName":" S ","description":"  "}]""").previews.single()
        assertEquals("T", p.title)
        assertEquals("S", p.siteName)
        assertNull(p.description)
        assertEquals("T", read("""[{"id":"p","url":"https://e.org/","title":"T"}]""").previews.single().spoken)
    }

    @Test
    fun `a card arriving by an edit event leaves editedAt alone, so no edited mark`() {
        val before = json.decodeFromString<ChatMessage>(message("m9", 9, ME, "Noé", "see https://example.org/a"))
        val after = json.decodeFromString<ChatMessage>(withPreviews(message("m9", 9, ME, "Noé", "see https://example.org/a"), "[${card()}]"))
        val merged = mergeMessages(listOf(before), listOf(after)).single()
        assertEquals(1, merged.previews.size)
        assertNull(merged.editedAt)
        // An author's edit does carry editedAt, and then the mark shows.
        val edited = json.decodeFromString<ChatMessage>(message("m9", 9, ME, "Noé", "x", editedAt = "2026-12-23T10:00:00.000Z"))
        assertEquals("2026-12-23T10:00:00.000Z", mergeMessages(listOf(merged), listOf(edited)).single().editedAt)
    }
}

class ChatLinkPreviewsRulesTest {
    private fun preview(image: ChatPreviewImage? = null, video: Boolean = false) =
        ChatLinkPreview("p", "https://e.org/", "S", "T", null, video, image)

    @Test
    fun `no picture, or one that failed to load, is a text card`() {
        assertEquals(ChatLinkPreviewLayout.TextOnly, ChatLinkPreviewLayout.of(preview()))
        assertEquals(ChatLinkPreviewLayout.TextOnly, ChatLinkPreviewLayout.of(preview(ChatPreviewImage("/p", 100, 100, true)), imageFailed = true))
    }

    @Test
    fun `large is across the card at its own ratio, small is a thumbnail`() {
        assertEquals(ChatLinkPreviewLayout.Thumbnail, ChatLinkPreviewLayout.of(preview(ChatPreviewImage("/p", 600, 600, false))))
        assertEquals(ChatLinkPreviewLayout.Large(2f, false), ChatLinkPreviewLayout.of(preview(ChatPreviewImage("/p", 1000, 500, true))))
        // Very wide or very tall pictures are cropped into the allowed ratios.
        assertEquals(ChatLinkPreviewLayout.Large(2.5f, false), ChatLinkPreviewLayout.of(preview(ChatPreviewImage("/p", 4000, 500, true))))
        assertEquals(ChatLinkPreviewLayout.Large(0.5f, false), ChatLinkPreviewLayout.of(preview(ChatPreviewImage("/p", 100, 900, true))))
    }

    @Test
    fun `a video is cropped to 16 by 9 with a play mark whatever its size`() {
        assertEquals(ChatLinkPreviewLayout.Large(16f / 9f, true), ChatLinkPreviewLayout.of(preview(ChatPreviewImage("/p", 480, 640, true), video = true)))
    }

    private val mine = ChatMessage("m", "1", TEAM, ME, "Noé", text = "x", createdAt = "t", previews = listOf(preview()))

    @Test
    fun `only the author removes a card, never on a bot's, a webhook's, a deleted or a cardless message`() {
        assertTrue(ChatLinkPreviewRules.canRemove(mine, ME))
        assertFalse(ChatLinkPreviewRules.canRemove(mine, LEA))
        assertFalse(ChatLinkPreviewRules.canRemove(mine, null))
        assertFalse(ChatLinkPreviewRules.canRemove(mine.copy(authorId = null), null))
        assertFalse(ChatLinkPreviewRules.canRemove(mine.copy(botId = "b"), ME))
        assertFalse(ChatLinkPreviewRules.canRemove(mine.copy(webhook = true), ME))
        assertFalse(ChatLinkPreviewRules.canRemove(mine.copy(deletedAt = "d"), ME))
        assertFalse(ChatLinkPreviewRules.canRemove(mine.copy(previews = emptyList()), ME))
    }
}

class ChatLinkPreviewsThreadTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val one = "/api/chat/conversations/$TEAM/messages"

    @AfterEach
    fun close() {
        mock.close()
        ChatFocus.reset()
    }

    private fun open(): ChatThreadViewModel {
        routes.on("GET /api/chat/me", 200, ME_IN_ORG)
        routes.on("POST /api/chat/conversations/$TEAM/read", 200, """{"ok":true}""")
        routes.on(
            "GET $one", 200,
            page(withPreviews(message("m8", 8, LEA, "Léa", "Bonjour"), "[${card(id = "q1")}]"), withPreviews(message("m9", 9, ME, "Noé", "Salut"), "[${card()},${card(id = "p2")}]")),
        )
        return ChatThreadViewModel(SavedStateHandle(mapOf("id" to TEAM, "name" to "support", "kind" to "team")), repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback())
    }

    @Test
    fun `the author removes a card, the route is called and the message shows the answer, editedAt unchanged`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on("DELETE $one/m9/previews/p1", 200, """{"message":${withPreviews(message("m9", 9, ME, "Noé", "Salut"), "[${card(id = "p2")}]")}}""")
        vm.removePreview("m9", "p1")
        val s = vm.state.until { it.messages.first { m -> m.id == "m9" }.previews.size == 1 }
        assertEquals(listOf("p2"), s.messages.first { it.id == "m9" }.previews.map { it.id })
        assertNull(s.messages.first { it.id == "m9" }.editedAt)
        assertEquals(1, routes.calls("DELETE $one/m9/previews/p1").size)
    }

    @Test
    fun `another member's card is never sent to the server`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        vm.removePreview("m8", "q1")
        assertTrue(routes.calls("DELETE $one/m8/previews/q1").isEmpty())
        assertEquals(1, vm.state.value.messages.first { it.id == "m8" }.previews.size)
    }

    @Test
    fun `a removal the server refuses is said and the card stays`() = runTest {
        val vm = open()
        vm.sync()
        vm.state.until { !it.loading }
        routes.on("DELETE $one/m9/previews/p1", 403, """{"error":"x","code":"chat_not_author"}""")
        vm.removePreview("m9", "p1")
        val s = vm.state.until { it.notice != null }
        assertTrue(s.notice == ChatError.NotAuthor || s.notice == ChatError.PreviewRemove)
        assertEquals(2, s.messages.first { it.id == "m9" }.previews.size)
    }
}
