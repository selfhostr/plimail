package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.ui.ChatFocus
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension

/** The posts list and the open post, as the thread's view model serves them. */
class PostsViewModelTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val repository = ChatRepository(mock.api<ChatApi>())
    private val base = "/api/chat/conversations/$TEAM"

    @AfterEach
    fun close() = mock.close()

    private fun vm(postId: String? = null, posts: Boolean = postId == null): ChatThreadViewModel {
        val args = buildMap<String, Any?> {
            put("id", TEAM); put("name", "annonces"); put("kind", "team")
            if (postId != null) put("postId", postId) else put("posts", posts)
        }
        return ChatThreadViewModel(SavedStateHandle(args), repository, FakeFiles(), NoMedia, NoVoiceCapture, idlePlayback())
    }

    private fun summary(id: String, at: String, author: String = LEA, name: String = "Léa", heading: String = "Titre $id", replies: Int = 0, hook: String? = null) =
        """{"id":"$id","title":null,"authorId":${if (hook != null) "null" else "\"$author\""},"authorName":"$name","createdAt":"$at","lastActivityAt":"$at",
        "replyCount":$replies,"excerpt":"x","deleted":false,"webhookId":${hook?.let { "\"$it\"" } ?: "null"},"heading":"$heading","preview":"suite","status":null}"""

    private fun postsPage(vararg rows: String, hasMore: Boolean = false) = """{"posts":[${rows.joinToString(",")}],"hasMore":$hasMore}"""

    private val conversation = """{"id":"$TEAM","kind":"team","name":"annonces","unread":0,"mentioned":false,"lastReadSeq":"0","createdBy":"$LEA","posts":true}"""

    private fun common(role: String = ME_IN_ORG) {
        routes.on("GET /api/chat/me", 200, role)
        routes.on("GET /api/chat/members", 200, """{"members":[]}""")
        routes.on("GET $base/members", 200, """{"members":[]}""")
        routes.on("GET /api/chat/conversations", 200, """{"conversations":[$conversation]}""")
        routes.on("GET $base/webhooks", 200, """{"webhooks":[{"id":"w1","name":"ci","mine":true}]}""")
        routes.on("GET $base/messages", 200, page(message("m9", 9, OMAR, "Omar", "Salut")))
        routes.on("POST $base/read", 200, """{"ok":true}""")
    }

    @Test
    fun `the posts list reads the first page, marks the channel read, and knows more exist`() = runTest {
        common()
        routes.on("GET $base/posts", 200, postsPage(summary("p2", "2026-12-23T12:00:00Z"), summary("p1", "2026-12-23T10:00:00Z"), hasMore = true))
        val vm = vm()
        val front = backgroundScope.launch { vm.follow() }
        val s = vm.state.until { !it.loading }
        assertTrue(s.postsList)
        assertEquals(ThreadMode.PostList, s.mode)
        assertEquals(listOf("p2", "p1"), s.postList.map { it.id })
        assertTrue(s.postsHasMore)
        // No message list is read, the channel is marked read up to the newest message.
        assertEquals("""{"seq":"9"}""", routes.awaitCalls("POST $base/read").first().body.readUtf8())
        front.cancel()
    }

    @Test
    fun `a list left while its newest message is read is marked on the way back`() = runTest {
        common()
        routes.on("GET $base/posts", 200, postsPage(summary("p1", "2026-12-23T10:00:00Z")))
        routes.reset("GET $base/messages")
        routes.on("GET $base/messages", 200, page(message("m9", 9, OMAR, "Omar", "Salut")), lateMs = 500)
        val vm = vm()
        val front = backgroundScope.launch { vm.follow() }
        routes.awaitCalls("GET $base/messages")
        front.cancelAndJoin()
        withContext(Dispatchers.Default) { delay(1_000) }
        assertTrue(routes.calls("POST $base/read").isEmpty())
        val again = backgroundScope.launch { vm.follow() }
        routes.awaitCalls("POST $base/read")
        again.cancel()
    }

    @Test
    fun `a list that is not on the front reads again but marks nothing read`() = runTest {
        common()
        routes.on("GET $base/posts", 200, postsPage(summary("p1", "2026-12-23T10:00:00Z")))
        val vm = vm()
        val front = backgroundScope.launch { vm.follow() }
        vm.state.until { !it.loading }
        routes.awaitCalls("POST $base/read")
        // A post opens over the list, or the app leaves: the screen no longer follows. A push then has it read again.
        front.cancelAndJoin()
        val marked = routes.calls("POST $base/read").size
        routes.reset("GET $base/posts")
        routes.on("GET $base/posts", 200, postsPage(summary("p2", "2026-12-23T12:00:00Z"), summary("p1", "2026-12-23T10:00:00Z")))
        vm.sync()
        vm.state.until { it.postList.size == 2 }
        // The mark would follow the page at once.
        withContext(Dispatchers.Default) { delay(400) }
        assertEquals(marked, routes.calls("POST $base/read").size)
        // Back in front: read.
        val again = backgroundScope.launch { vm.follow() }
        assertEquals(marked + 1, routes.awaitCalls("POST $base/read", marked + 1).size)
        again.cancel()
    }

    @Test
    fun `each new entering of the channel is another visit, a second screen model too`() = runTest {
        common()
        routes.on("GET $base/posts", 200, postsPage(summary("p1", "2026-12-23T10:00:00Z")))
        val vm = vm()
        val first = vm.state.value.visit
        assertNotEquals(first, vm().state.value.visit)
        ChatFocus.enteredAgain("another")
        assertEquals(first, vm.state.value.visit)
        ChatFocus.enteredAgain(TEAM)
        assertNotEquals(first, vm.state.until { it.visit != first }.visit)
    }

    @Test
    fun `older posts are asked before the last activity and go under the list`() = runTest {
        common()
        routes.on("GET $base/posts", 200, postsPage(summary("p2", "2026-12-23T12:00:00Z"), hasMore = true))
        val vm = vm()
        vm.sync()
        vm.state.until { !it.loading }
        routes.reset("GET $base/posts")
        routes.on("GET $base/posts", 200, postsPage(summary("p1", "2026-12-22T10:00:00Z")))
        vm.loadOlder()
        val s = vm.state.until { it.postList.size == 2 }
        assertEquals(listOf("p2", "p1"), s.postList.map { it.id })
        assertFalse(s.postsHasMore)
        assertEquals("2026-12-23T12:00:00Z", routes.calls("GET $base/posts").last().requestUrl!!.queryParameter("before"))
    }

    @Test
    fun `a failed first read shows the error to retry, nothing else`() = runTest {
        common()
        routes.on("GET $base/posts", 500, """{"error":"boom"}""")
        val vm = vm()
        vm.sync()
        val s = vm.state.until { !it.loading }
        assertTrue(s.error != null)
        assertTrue(s.postList.isEmpty())
    }

    @Test
    fun `publishing says what is missing, then sends the title, and the new post opens`() = runTest {
        common()
        routes.on("GET $base/posts", 200, postsPage(summary("p1", "2026-12-23T10:00:00Z")))
        routes.on("POST $base/messages", 200, """{"message":${message("pNew", 12, ME, "Noé", "Le texte")}}""")
        val vm = vm()
        vm.sync()
        vm.state.until { !it.loading }
        vm.onDraft("Le texte")
        vm.send()
        assertEquals(PublishProblem.TitleRequired, vm.state.value.postProblem)
        vm.onPostTitle("Mon titre")
        assertNull(vm.state.value.postProblem)
        vm.onDraft("  ")
        vm.send()
        assertEquals(PublishProblem.BodyRequired, vm.state.value.postProblem)
        vm.onDraft("Le texte")
        vm.send()
        val s = vm.state.until { it.publishedPostId != null }
        assertEquals("pNew", s.publishedPostId)
        assertEquals("", s.draft)
        assertEquals("", s.postTitle)
        val body = routes.calls("POST $base/messages").single().body.readUtf8()
        assertTrue(body.contains(""""title":"Mon titre""""), body)
        assertFalse(body.contains("parentId"), body)
        vm.publishedHandled()
        assertNull(vm.state.value.publishedPostId)
    }

    @Test
    fun `an open post is read with its replies, its heading and bodyStart, and does not mark the channel read`() = runTest {
        common()
        routes.on(
            "GET $base/posts/p1", 200,
            """{"post":${message("p1", 3, LEA, "Léa", "Titre\\n\\nCorps")},"replies":[${message("r1", 5, OMAR, "Omar", "Ok").replace("\"webhook\":false", "\"webhook\":false,\"parentId\":\"p1\"")}],"heading":"Titre","bodyStart":5}""",
        )
        val vm = vm(postId = "p1")
        vm.sync()
        val s = vm.state.until { !it.loading }
        assertEquals(ThreadMode.Post, s.mode)
        assertEquals("p1", s.post?.id)
        assertEquals(listOf("r1"), s.replies.map { it.id })
        assertEquals("Titre", s.postHeading)
        assertEquals(5, s.postBodyStart)
        // The post's own reads: nothing is marked read from here, the list does it.
        assertTrue(routes.calls("POST $base/read").isEmpty())
        // The post is not editable from its screen (the edit of a post comes later).
        assertFalse(s.canChange(s.post!!.copy(authorId = s.myId)))
    }

    @Test
    fun `a reply is sent as the answer to the post`() = runTest {
        common()
        routes.on("GET $base/posts/p1", 200, """{"post":${message("p1", 3, LEA, "Léa", "Titre")},"replies":[],"heading":"Titre","bodyStart":0}""")
        routes.on("POST $base/messages", 200, """{"message":${message("r9", 9, ME, "Noé", "Merci")}}""")
        val vm = vm(postId = "p1")
        vm.sync()
        vm.state.until { !it.loading }
        vm.onDraft("Merci")
        vm.send()
        vm.state.until { it.replies.any { r -> r.id == "r9" } }
        val body = routes.calls("POST $base/messages").single().body.readUtf8()
        assertTrue(body.contains(""""parentId":"p1""""), body)
        assertFalse(body.contains(""""title""""), body)
    }

    @Test
    fun `the user's own post is deleted from its screen and the screen then closes`() = runTest {
        common()
        routes.on("GET $base/posts/p1", 200, """{"post":${message("p1", 3, ME, "Noé", "Titre")},"replies":[],"heading":"Titre","bodyStart":0}""")
        routes.on("DELETE $base/messages/p1", 200, """{"message":${message("p1", 3, ME, "Noé", "", deletedAt = "2026-12-23T11:00:00Z")}}""")
        val vm = vm(postId = "p1")
        vm.sync()
        vm.state.until { !it.loading }
        vm.deleteMessage("p1")
        val s = vm.state.until { it.postDeleted }
        assertTrue(s.postDeleted)
        vm.postDeletedHandled()
        assertFalse(vm.state.value.postDeleted)
    }

    @Test
    fun `a manager deletes anyone's post from a row, and the list is read again`() = runTest {
        common(ME_ADMIN)
        routes.on("GET $base/posts", 200, postsPage(summary("p1", "2026-12-23T10:00:00Z", replies = 2)))
        routes.on("DELETE $base/messages/p1", 200, """{"message":${message("p1", 3, LEA, "Léa", "", deletedAt = "2026-12-23T11:00:00Z")}}""")
        val vm = vm()
        vm.sync()
        vm.state.until { it.postList.isNotEmpty() && it.isAdmin }
        assertEquals(ChatDeletePrompt.PostWithReplies(2), vm.state.value.deletePromptFor(vm.state.value.postList.single()))
        routes.reset("GET $base/posts")
        routes.on("GET $base/posts", 200, postsPage())
        vm.deletePost("p1")
        val s = vm.state.until { it.postList.isEmpty() }
        assertTrue(s.postList.isEmpty())
        assertEquals(1, routes.calls("DELETE $base/messages/p1").size)
    }

    @Test
    fun `someone who may not delete a row gets no tool and no call`() = runTest {
        common()
        routes.on("GET $base/posts", 200, postsPage(summary("p1", "2026-12-23T10:00:00Z")))
        val vm = vm()
        vm.sync()
        val s = vm.state.until { it.postList.isNotEmpty() && it.conversation != null }
        assertNull(s.deletePromptFor(s.postList.single()))
        vm.deletePost("p1")
        assertTrue(routes.calls("DELETE $base/messages/p1").isEmpty())
    }

    @Test
    fun `the maker of a webhook deletes its post from a row`() = runTest {
        common()
        routes.on("GET $base/posts", 200, postsPage(summary("h1", "2026-12-23T10:00:00Z", hook = "w1")))
        val vm = vm()
        vm.sync()
        val s = vm.state.until { it.postList.isNotEmpty() && it.mineWebhooks.isNotEmpty() }
        assertEquals(ChatDeletePrompt.Post, s.deletePromptFor(s.postList.single()))
    }

    private fun titled(id: String, author: String, name: String, text: String, title: String?, editedAt: String? = null) =
        message(id, 3, author, name, text, editedAt = editedAt).replace("\"webhook\":false", "\"webhook\":false" + (title?.let { ",\"title\":\"$it\"" } ?: ""))

    private suspend fun openPost(post: String): ChatThreadViewModel {
        common()
        routes.on("GET $base/posts/p1", 200, """{"post":$post,"replies":[],"heading":"Mon titre","bodyStart":0}""")
        val vm = vm(postId = "p1")
        vm.sync()
        vm.state.until { !it.loading && it.conversation != null }
        return vm
    }

    @Test
    fun `any member edits someone else's post, the title and the text go with the opened editedAt`() = runTest {
        val vm = openPost(titled("p1", LEA, "Léa", "Texte", "Mon titre", editedAt = "2026-12-23T09:00:00.000Z"))
        assertTrue(vm.state.value.canEdit(vm.state.value.post!!))
        vm.startPostEdit()
        assertTrue(vm.state.value.postEdit!!.titleEditable)
        routes.on("PATCH $base/messages/p1", 200, """{"message":${titled("p1", LEA, "Léa", "Nouveau", "Autre titre", editedAt = "2026-12-23T10:00:00.000Z")}}""")
        vm.onPostEditTitle("Autre titre")
        vm.onPostEditText("Nouveau")
        vm.savePostEdit()
        vm.state.until { it.postEdit == null }
        val body = routes.calls("PATCH $base/messages/p1").single().body.readUtf8()
        assertTrue(body.contains(""""title":"Autre titre""""), body)
        assertTrue(body.contains(""""text":"Nouveau""""), body)
        assertTrue(body.contains(""""expectedEditedAt":"2026-12-23T09:00:00.000Z""""), body)
    }

    @Test
    fun `Back on an editor with nothing changed closes at once, with typed text it asks first and keeps the text`() = runTest {
        val vm = openPost(titled("p1", ME, "Noé", "Texte", "Mon titre"))
        vm.startPostEdit()
        vm.askCancelPostEdit()
        assertNull(vm.state.value.postEdit)
        vm.startPostEdit()
        vm.onPostEditText("Texte changé")
        vm.askCancelPostEdit()
        val asked = vm.state.value.postEdit!!
        assertTrue(asked.confirmDiscard)
        assertEquals("Texte changé", asked.text)
        // « Continuer » : back to the text. Back again, then « Abandonner » : gone.
        vm.keepPostEdit()
        assertFalse(vm.state.value.postEdit!!.confirmDiscard)
        assertEquals("Texte changé", vm.state.value.postEdit!!.text)
        vm.askCancelPostEdit()
        vm.cancelPostEdit()
        assertNull(vm.state.value.postEdit)
        // Typing the original text back is no change; a changed title counts.
        vm.startPostEdit()
        vm.onPostEditText("x")
        vm.onPostEditText("Texte")
        assertFalse(vm.state.value.postEdit!!.changed)
        vm.onPostEditTitle("Autre")
        assertTrue(vm.state.value.postEdit!!.changed)
    }

    @Test
    fun `a post never edited is sent with a null expectedEditedAt, and an unchanged title is left out`() = runTest {
        val vm = openPost(titled("p1", ME, "Noé", "Texte", "Mon titre"))
        vm.startPostEdit()
        routes.on("PATCH $base/messages/p1", 200, """{"message":${titled("p1", ME, "Noé", "Autre", "Mon titre", editedAt = "2026-12-23T10:00:00.000Z")}}""")
        vm.onPostEditText("Autre")
        vm.savePostEdit()
        vm.state.until { it.postEdit == null }
        val body = routes.calls("PATCH $base/messages/p1").single().body.readUtf8()
        assertTrue(body.contains(""""expectedEditedAt":null"""), body)
        assertFalse(body.contains(""""title""""), body)
    }

    @Test
    fun `the title is offered only when the server gives it back`() = runTest {
        val vm = openPost(titled("p1", ME, "Noé", "Texte", null))
        vm.startPostEdit()
        assertFalse(vm.state.value.postEdit!!.titleEditable)
    }

    @Test
    fun `a conflict keeps what was typed and offers the new version or saving over it`() = runTest {
        val vm = openPost(titled("p1", LEA, "Léa", "Texte", "Mon titre"))
        vm.startPostEdit()
        routes.on("PATCH $base/messages/p1", 409, """{"code":"chat_edit_conflict","message":"changed"}""")
        routes.reset("GET $base/posts/p1")
        routes.on("GET $base/posts/p1", 200, """{"post":${titled("p1", LEA, "Léa", "Version d'Omar", "Mon titre", editedAt = "2026-12-23T11:00:00.000Z")},"replies":[],"heading":"Mon titre","bodyStart":0}""")
        vm.onPostEditText("Mon texte")
        vm.savePostEdit()
        val conflict = vm.state.until { it.postEdit?.newer != null }.postEdit!!
        assertEquals(ChatError.EditConflict, conflict.error)
        assertEquals("Mon texte", conflict.text)
        // Saving over it: the new editedAt is the one expected.
        routes.reset("PATCH $base/messages/p1")
        routes.on("PATCH $base/messages/p1", 200, """{"message":${titled("p1", LEA, "Léa", "Mon texte", "Mon titre", editedAt = "2026-12-23T12:00:00.000Z")}}""")
        vm.overwriteNewerPost()
        vm.state.until { it.postEdit == null }
        // The refused save, then the one over the new version.
        val saves = routes.calls("PATCH $base/messages/p1").map { it.body.readUtf8() }
        assertEquals(2, saves.size)
        assertTrue(saves[0].contains(""""expectedEditedAt":null"""), saves[0])
        val body = saves[1]
        assertTrue(body.contains(""""expectedEditedAt":"2026-12-23T11:00:00.000Z""""), body)
    }

    @Test
    fun `an external user edits only their own post, and a member does not edit a reply`() = runTest {
        val vm = openPost(titled("p1", LEA, "Léa", "Texte", "Mon titre"))
        val s = vm.state.value
        assertFalse(s.copy(external = true).canEdit(s.post!!))
        assertTrue(s.copy(external = true).canEdit(s.post!!.copy(authorId = s.myId)))
        assertFalse(s.canEdit(s.post!!.copy(parentId = "p0")))
        assertTrue(s.copy(isAdmin = true).canEdit(s.post!!.copy(parentId = "p0")))
    }

    @Test
    fun `a problem keeps the editor open with its text, nothing is sent`() = runTest {
        val vm = openPost(titled("p1", ME, "Noé", "Texte", "Mon titre"))
        vm.startPostEdit()
        vm.onPostEditTitle("  ")
        vm.savePostEdit()
        assertEquals(PublishProblem.TitleRequired, vm.state.value.postEdit!!.problem)
        assertTrue(routes.calls("PATCH $base/messages/p1").isEmpty())
    }
}
