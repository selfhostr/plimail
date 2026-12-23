package io.selfhostr.plimail.feature.chat

import androidx.lifecycle.SavedStateHandle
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
        vm.sync()
        val s = vm.state.until { !it.loading }
        assertTrue(s.postsList)
        assertEquals(ThreadMode.PostList, s.mode)
        assertEquals(listOf("p2", "p1"), s.postList.map { it.id })
        assertTrue(s.postsHasMore)
        // No message list is read, the channel is marked read up to the newest message.
        assertEquals("""{"seq":"9"}""", routes.awaitCalls("POST $base/read").single().body.readUtf8())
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
}
