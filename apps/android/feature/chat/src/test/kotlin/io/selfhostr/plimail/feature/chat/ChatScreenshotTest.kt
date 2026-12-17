package io.selfhostr.plimail.feature.chat

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Instant

/** JVM screenshots of Messagerie, light and dark, and the empty states read at the largest font. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
class ChatScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    /** Pictures drawn on the spot: a gradient by path, the word GIF on those of a GIF, so a shot shows where each one sits. */
    private object FakeMedia : ChatMedia {
        private fun drawn(seed: String, w: Int, h: Int, label: String?): ChatPicture {
            val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            val a = 0xFF000000.toInt() or (seed.hashCode() and 0xFFFFFF)
            val b = 0xFF000000.toInt() or ((seed.hashCode() * 31) and 0xFFFFFF)
            canvas.drawRect(0f, 0f, w.toFloat(), h.toFloat(), Paint().apply { shader = LinearGradient(0f, 0f, w.toFloat(), h.toFloat(), a, b, Shader.TileMode.CLAMP) })
            if (label != null) {
                val paint = Paint().apply { color = 0xFFFFFFFF.toInt(); textSize = h / 4f; isAntiAlias = true; isFakeBoldText = true }
                canvas.drawText(label, w / 2f - paint.measureText(label) / 2, h / 2f, paint)
            }
            return ChatPicture.Still(bitmap.asImageBitmap())
        }

        override suspend fun picture(path: String, maxPx: Int, animate: Boolean): ChatPicture =
            drawn(path, 320, 240, if ("gifs" in path || "giphy" in path) "GIF" else null)

        override suspend fun localPicture(uri: String, maxPx: Int): ChatPicture = drawn(uri, 200, 200, null)

        override suspend fun file(path: String, name: String): File = throw UnsupportedOperationException()
    }

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { CompositionLocalProvider(LocalChatMedia provides FakeMedia) { content() } } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/chat_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/chat_${name}_dark.png")
    }

    private val lea = ChatMember(LEA, "lea", "Léa Martin", online = true)
    private val omar = ChatMember(OMAR, "omar", "Omar Benali")
    private val now = Instant.now().toString()

    private fun conv(id: String, kind: String, name: String, unread: Int = 0, peer: ChatMember? = null) =
        ChatConversation(id, kind, name, peer, unread, lastMessageAt = now)

    private val thirdPerson = ChatMember("44444444-4444-4444-8444-444444444444", "sam", "Sam Roy")

    private val list = ChatListUiState(
        loading = false,
        org = ChatOrg("o1", "Atelier Lac"),
        isAdmin = true,
        unreadTotal = 4,
        presence = mapOf(LEA to ChatStatus.Online, OMAR to ChatStatus.Dnd),
        photos = mapOf(LEA to "/api/chat/photos/$LEA?v=1"),
        mine = MyChat(userId = ME, effective = ChatStatus.Online, photo = null),
        rows = listOf(
            ConversationRow(conv("t1", "team", "général", unread = 3), "Omar : On déjeune à midi ?"),
            ConversationRow(conv("t2", "team", "support"), "Léa : Ticket 4521 clos"),
            ConversationRow(conv("d1", "direct", "Léa Martin", unread = 1, peer = lea), "📎 devis-lac.pdf"),
            ConversationRow(conv("d2", "direct", "Omar Benali", peer = omar), "Vous : Merci, c’est noté"),
            ConversationRow(conv("d3", "direct", "Sam Roy", peer = thirdPerson), "GIF"),
        ),
    )

    @Test
    fun list() = shot("list") { ChatListScreen(list, object : ChatListActions {}) }

    @Test
    fun noOrganisation() = shot("no_org") { ChatListScreen(ChatListUiState(loading = false, noOrg = true), object : ChatListActions {}) }

    @Test
    fun emptyList() = shot("empty") { ChatListScreen(ChatListUiState(loading = false, org = ChatOrg("o1", "Atelier Lac")), object : ChatListActions {}) }

    private fun msg(id: Long, who: ChatMember?, text: String, minutesAgo: Long) = ChatMessage(
        id = "m$id", seq = id.toString(), conversationId = "t1", authorId = who?.id ?: ME, authorName = who?.label ?: "Noé",
        text = text, createdAt = Instant.now().minusSeconds(minutesAgo * 60).toString(),
    )

    private val thread = ChatThreadUiState(
        title = "général",
        myId = ME,
        loading = false,
        messages = listOf(
            msg(1, omar, "Bonjour à tous", 50),
            msg(2, omar, "Le serveur de test est de nouveau disponible.", 49),
            msg(3, lea, "Merci Omar !", 40),
            msg(4, null, "Je relance la recette cet après-midi.", 20),
            msg(5, null, "Quelqu’un a le lien du ticket ?", 19),
            msg(6, lea, "Oui, je te l’envoie.", 3),
        ),
    )

    @Test
    fun thread() = shot("thread") { ChatThreadScreen(thread, object : ChatThreadActions {}) }

    @Test
    fun threadDraft() = shot("thread_draft") { ChatThreadScreen(thread.copy(draft = "Merci, je regarde ça"), object : ChatThreadActions {}) }

    @Test
    fun newDirect() = shot("new") {
        NewDirectScreen(NewDirectUiState(people = listOf(lea, omar), loading = false), object : NewDirectActions {})
    }

    private val files = ThreadFiles

    private object ThreadFiles {
        val image = ChatAttachment("a1", "lac.jpg", "image/jpeg", 120_000, 640, 480, inline = true, url = "/api/chat/conversations/t1/attachments/a1")
        val pdf = ChatAttachment("a2", "devis-lac-decembre.pdf", "application/pdf", 340_000, null, null, inline = false, url = "/api/chat/conversations/t1/attachments/a2")
        val gif = ChatGifLink("https://media.giphy.com/media/x/giphy.gif", "/api/chat/gifs/media?u=x")
    }

    private val richThread = ChatThreadUiState(
        title = "général",
        myId = ME,
        loading = false,
        features = ChatFeatures(gifs = true),
        photos = mapOf(LEA to "/api/chat/photos/$LEA?v=1"),
        messages = listOf(
            msg(1, omar, "Voici la photo du lac ce matin.", 50).copy(attachments = listOf(files.image), reactions = listOf(ChatReaction("👍", 3, true), ChatReaction("❤️", 1, false))),
            msg(2, lea, "Et le devis, pour ceux qui l’attendent.", 30).copy(attachments = listOf(files.pdf)),
            msg(3, null, "https://media.giphy.com/media/x/giphy.gif", 12).copy(gifs = listOf(files.gif), reactions = listOf(ChatReaction("😂", 2, false))),
            msg(4, lea, "Merci !", 3).copy(reactions = listOf(ChatReaction("🙏", 1, true))),
        ),
    )

    @Test
    fun threadWithFilesGifAndReactions() = shot("thread_media") { ChatThreadScreen(richThread, object : ChatThreadActions {}) }

    @Test
    fun threadWithPendingFiles() = shot("thread_pending") {
        ChatThreadScreen(
            richThread.copy(
                draft = "Les photos du chantier",
                attachments = listOf(
                    PendingAttachment(1, "content://p/1", "chantier.jpg", "image/jpeg", 2_000_000, progress = 0.6f),
                    PendingAttachment(2, "content://p/2", "plan.pdf", "application/pdf", 340_000, uploaded = files.pdf, progress = 1f),
                    PendingAttachment(3, "content://p/3", "gros.zip", "application/zip", 9_000_000, failed = true),
                ),
            ),
            object : ChatThreadActions {},
        )
    }

    @Test
    fun newGroup() = shot("group") {
        val people = listOf(lea, omar, thirdPerson)
        NewGroupScreen(
            NewGroupUiState(
                people = people,
                name = "Projet Lac",
                picked = listOf(LEA, OMAR),
                loading = false,
                presence = mapOf(LEA to ChatStatus.Online),
                photos = mapOf(LEA to "/api/chat/photos/$LEA?v=1"),
            ),
            object : NewGroupActions {},
        )
    }

    @Test
    fun profile() = shot("profile") {
        androidx.compose.material3.Surface(color = io.selfhostr.plimail.core.designsystem.PlimailTheme.colors.surfaceRaised) {
            ProfilePanel(MyChat(userId = ME, chosen = ChatStatus.Away, effective = ChatStatus.Away, calendarDnd = true, photo = "/api/chat/photos/$ME?v=3"), object : ChatListActions {})
        }
    }

    @Test
    fun `the compose button of a member goes straight to a person, an admin's offers the group`() {
        var newMessage = 0
        var newGroup = 0
        val actions = object : ChatListActions {
            override fun newMessage() { newMessage++ }
            override fun newGroup() { newGroup++ }
        }
        var admin by mutableStateOf(false)
        compose.setContent { PlimailTheme { ChatListScreen(list.copy(isAdmin = admin), actions) } }
        compose.onNodeWithTag("newChatButton").performClick()
        assertEquals(1, newMessage)
        admin = true
        compose.waitForIdle()
        compose.onNodeWithTag("newChatButton").performClick()
        compose.onNodeWithText("Nouveau groupe").assertIsDisplayed()
        compose.onNodeWithText("Nouveau groupe").performClick()
        assertEquals(1, newGroup)
        // The title says the same as the Agenda's, without the organisation under it.
        compose.onNodeWithText("Messagerie").assertIsDisplayed()
        compose.onNodeWithText("Atelier Lac").assertDoesNotExist()
    }

    @Test
    fun `the thread shows the GIF button only when the server offers GIFs`() {
        var on by mutableStateOf(true)
        compose.setContent { PlimailTheme { ChatThreadScreen(richThread.copy(features = ChatFeatures(gifs = on)), object : ChatThreadActions {}) } }
        compose.onNodeWithTag("gifButton").assertIsDisplayed()
        on = false
        compose.waitForIdle()
        compose.onNodeWithTag("gifButton").assertDoesNotExist()
    }

    @Test
    fun `a tap on a reaction chip toggles it, a tap on a file opens it`() {
        var toggled: Pair<String, String>? = null
        var opened: ChatAttachment? = null
        compose.setContent {
            PlimailTheme {
                CompositionLocalProvider(LocalChatMedia provides FakeMedia) {
                    ChatThreadScreen(
                        richThread,
                        object : ChatThreadActions {
                            override fun toggleReaction(messageId: String, emoji: String) { toggled = messageId to emoji }
                            override fun open(attachment: ChatAttachment) { opened = attachment }
                        },
                    )
                }
            }
        }
        compose.onNodeWithTag("reaction-👍").performClick()
        assertEquals("m1" to "👍", toggled)
        compose.onNodeWithTag("file-a2").performClick()
        assertEquals("a2", opened!!.id)
    }

    @Test
    fun `the states with nothing to list are readable at the largest font`() {
        compose.setContent {
            PlimailTheme { AtFontScale { ChatListScreen(ChatListUiState(loading = false, noOrg = true), object : ChatListActions {}) } }
        }
        compose.onNodeWithText("Pas encore d’organisation").assertIsDisplayed()
        compose.assertAccessible()
    }
}
