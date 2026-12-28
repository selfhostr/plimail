package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.testing.MainDispatcherExtension
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.extension.RegisterExtension
import java.io.File

class ChatRoomPhotosTest {
    @JvmField
    @RegisterExtension
    val main = MainDispatcherExtension()

    private val mock = MockServer(token = "plmd_t")
    private val routes = Routes(mock.server)
    private val media = object : ChatMedia {
        override suspend fun picture(path: String, maxPx: Int, animate: Boolean): ChatPicture? = null

        override suspend fun localPicture(uri: String, maxPx: Int): ChatPicture? = null

        override suspend fun file(path: String, name: String): File = throw UnsupportedOperationException()
    }
    private val recents = RecentChats()
    private val repository = ChatRepository(mock.api<ChatApi>(), recents)
    private val photos = ChatRoomPhotos(repository, media)

    @AfterEach
    fun stop() = mock.close()

    private fun member(id: String, photo: String?) =
        """{"id":"$id","username":"u","displayName":"U","role":"member","online":false${photo?.let { ""","photoUrl":"$it"""" } ?: ""}}"""

    @Test
    fun `a member's photo path is found by the user id in any case, and the members are read once`() = runTest {
        routes.on("GET /api/chat/members", 200, """{"members":[${member("AB12", "/api/chat/photos/ab12")},${member("cd34", null)}]}""")
        assertEquals("/api/chat/photos/ab12", photos.pathOf("ab12"))
        assertEquals("/api/chat/photos/ab12", photos.pathOf("AB12"))
        assertEquals(1, routes.calls("GET /api/chat/members").size)
    }

    @Test
    fun `no photo, an unknown person or an unreadable picture give null so the initial stays`() = runTest {
        routes.on("GET /api/chat/members", 200, """{"members":[${member("cd34", null)}]}""")
        assertNull(photos.pathOf("cd34"))
        assertNull(photos.pathOf("nobody"))
        assertNull(photos.photoOf("cd34", 256))
    }

    @Test
    fun `another account starts from nothing`() = runTest {
        routes.on("GET /api/chat/members", 200, """{"members":[${member("ab12", "/api/chat/photos/ab12")}]}""")
        routes.on("GET /api/chat/me", 200, """{"org":{"id":"o","name":"O"},"userId":"first","role":"member","features":{},"unreadTotal":0}""")
        routes.on("GET /api/chat/me", 200, """{"org":{"id":"o","name":"O"},"userId":"second","role":"member","features":{},"unreadTotal":0}""")
        assertEquals("/api/chat/photos/ab12", photos.pathOf("ab12"))
        assertEquals("first", repository.myId())
        assertEquals("first", repository.myId())
        recents.clear()
        routes.reset("GET /api/chat/members")
        routes.on("GET /api/chat/members", 200, """{"members":[]}""")
        assertNull(photos.pathOf("ab12"))
        assertEquals("second", repository.myId())
    }
}
