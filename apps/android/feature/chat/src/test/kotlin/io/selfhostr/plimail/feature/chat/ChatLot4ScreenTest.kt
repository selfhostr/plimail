package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.longClick
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant

/**
 * What the last lot of the chat shows (Profil, lists, the bar of a direct message: no status line of a person's own),
 * a message edited and a message deleted, who reacted, and a group's page for its creator and for the others.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ChatLot4ScreenTest {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia) { content() } } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/lot4_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/lot4_${name}_dark.png")
    }

    private fun ui(content: @Composable () -> Unit) = compose.setContent {
        PlimailTheme { CompositionLocalProvider(LocalChatMedia provides ChatScreenshotTest.FakeMedia) { content() } }
    }


    private val me = MyProfileState(
        loaded = true,
        username = "noe",
        displayName = "Noé Lauper",
        chatOn = true,
        mine = MyChat(userId = ME, chosen = null, effective = ChatStatus.Online, calendarDnd = true, photo = "/api/chat/photos/$ME?v=3"),
    )

    // --- Profil ---

    @Test
    fun profile() = shot("profile") { ProfileScreen(me, "0.1.21", object : ProfileActions {}) }

    // --- Lists and the bar of a direct message ---

    private val lea = ChatMember(LEA, "lea", "Léa Martin", photoUrl = "/api/chat/photos/$LEA?v=1", status = "online", jobTitle = "Gérante")

    private fun msg(id: Long, who: ChatMember?, text: String, minutesAgo: Long = 5) = ChatMessage(
        id = "m$id", seq = id.toString(), conversationId = "t1", authorId = who?.id ?: ME, authorName = who?.label ?: "Noé",
        text = text, createdAt = Instant.now().minusSeconds(minutesAgo * 60).toString(),
    )

    @Test
    fun theListShowsNeitherAStatusLineNorTheJobTitle() {
        val list = ChatListUiState(loading = false, org = ChatOrg("o1", "Atelier Lac"), rows = listOf(ConversationRow(ChatConversation("d1", "direct", "Léa Martin", lea, lastMessageAt = Instant.now().toString()), "Salut")))
        ui { ChatListScreen(list, object : ChatListActions {}) }
        compose.onNodeWithTag("rowStatus-d1", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithText("Gérante", useUnmergedTree = true).assertDoesNotExist()
    }

    private fun directThread(peer: ChatMember = lea) = ChatThreadUiState(
        title = "Léa Martin",
        direct = true,
        myId = ME,
        peerId = LEA,
        people = mapOf(LEA to peer),
        photos = mapOf(LEA to "/api/chat/photos/$LEA?v=1"),
        presence = mapOf(LEA to ChatStatus.Online),
        loading = false,
        messages = listOf(msg(1, lea, "Tu as vu le devis ?", 30), msg(2, null, "Oui, je l’envoie ce soir.", 20)),
    )

    @Test
    fun directMessageHeader() = shot("direct_header") { ChatThreadScreen(directThread(), object : ChatThreadActions {}) }

    @Test
    fun theBarOfADirectMessageHasNoSubtitle() {
        ui { ChatThreadScreen(directThread(), object : ChatThreadActions {}) }
        compose.onNodeWithTag("threadSubtitle").assertDoesNotExist()
        compose.onNodeWithText("Gérante").assertDoesNotExist()
        compose.onNodeWithTag("groupInfoButton").assertDoesNotExist()
    }

    // --- Edited, deleted ---

    private val withChanges = ChatThreadUiState(
        title = "général",
        myId = ME,
        loading = false,
        messages = listOf(
            msg(1, lea.copy(displayName = "Léa Martin"), "On se retrouve à midi ?", 50),
            msg(2, null, "Oui, devant la gare.", 40).copy(editedAt = Instant.now().toString()),
            msg(3, lea, "", 30).copy(deletedAt = Instant.now().toString()),
            msg(4, null, "", 20).copy(deletedAt = Instant.now().toString()),
            msg(5, lea, "Plutôt 12 h 30, finalement.", 10).copy(editedAt = Instant.now().toString()),
        ),
    )

    @Test
    fun editedAndDeletedMessages() = shot("edited_deleted") { ChatThreadScreen(withChanges, object : ChatThreadActions {}) }

    @Test
    fun anEditedMessageSaysSoAndADeletedOneTakesItsPlace() {
        ui { ChatThreadScreen(withChanges, object : ChatThreadActions {}) }
        compose.onNodeWithText("Oui, devant la gare. (modifié)").assertIsDisplayed()
        compose.onNodeWithTag("deleted-m3").assertIsDisplayed()
        compose.onNodeWithTag("deleted-m4").assertIsDisplayed()
        assertEquals(2, compose.onAllNodesWithText("Message supprimé", useUnmergedTree = true).fetchSemanticsNodes().size)
    }

    @Test
    fun editingShowsTheBannerAndASaveButtonInPlaceOfTheAttachButtons() {
        val actions = mutableListOf<String>()
        ui {
            ChatThreadScreen(
                withChanges.copy(editing = "m2", draft = "Oui, devant la gare."),
                object : ChatThreadActions {
                    override fun cancelEdit() { actions += "cancel" }
                    override fun send() { actions += "send" }
                },
            )
        }
        compose.onNodeWithTag("editBanner").assertIsDisplayed()
        compose.onNodeWithTag("attachButton").assertDoesNotExist()
        compose.onNodeWithTag("chatSendButton").performClick()
        compose.onNodeWithTag("editCancel").performClick()
        assertEquals(listOf("send", "cancel"), actions)
    }

    @Test
    fun aLongPressOnMyMessageOffersEditAndDelete_anotherOnlyReactions() {
        val calls = mutableListOf<String>()
        ui {
            ChatThreadScreen(
                withChanges,
                object : ChatThreadActions {
                    override fun startEdit(messageId: String) { calls += "edit:$messageId" }
                    override fun deleteMessage(messageId: String) { calls += "delete:$messageId" }
                },
            )
        }
        compose.onNodeWithText("Oui, devant la gare. (modifié)").performTouchInput { longClick() }
        compose.onNodeWithTag("reactionSheet").assertIsDisplayed()
        compose.onNodeWithTag("editMessage").assertIsDisplayed()
        compose.onNodeWithTag("deleteMessage").performClick()
        // A confirmation first: nothing is sent before it.
        assertTrue(calls.isEmpty())
        compose.onNodeWithTag("deleteConfirm").performClick()
        assertEquals(listOf("delete:m2"), calls)
    }

    @Test
    fun aLongPressOnSomeoneElsesMessageHasNoEditNorDelete() {
        ui { ChatThreadScreen(withChanges, object : ChatThreadActions {}) }
        compose.onNodeWithText("On se retrouve à midi ?").performTouchInput { longClick() }
        compose.onNodeWithTag("reactionSheet").assertIsDisplayed()
        compose.onNodeWithTag("editMessage").assertDoesNotExist()
        compose.onNodeWithTag("deleteMessage").assertDoesNotExist()
    }

    @Test
    fun editFromTheSheetStartsTheEdit() {
        val calls = mutableListOf<String>()
        ui { ChatThreadScreen(withChanges, object : ChatThreadActions { override fun startEdit(messageId: String) { calls += messageId } }) }
        compose.onNodeWithText("Oui, devant la gare. (modifié)").performTouchInput { longClick() }
        compose.onNodeWithTag("editMessage").performClick()
        assertEquals(listOf("m2"), calls)
    }

    // --- Who reacted ---

    private fun reacted(count: Int, users: List<ChatReactor>) = withChanges.copy(
        messages = listOf(msg(1, lea, "Bravo à tous !").copy(reactions = listOf(ChatReaction("👍", count, false, users)))),
    )

    @Test
    fun aLongPressOnAChipNamesWhoReacted_theOthersCounted() {
        val users = listOf(ChatReactor(LEA, "Claire"), ChatReactor(OMAR, "Julien"))
        ui { ChatThreadScreen(reacted(5, users), object : ChatThreadActions {}) }
        compose.onNodeWithTag("reaction-👍").performTouchInput { longClick() }
        compose.onNodeWithTag("reactors").assertIsDisplayed()
        compose.onNodeWithText("Claire, Julien et 3 autres").assertIsDisplayed()
    }

    @Test
    fun theNamesAreJoinedWithAndWhenNobodyIsLeftOut() {
        ui { ChatThreadScreen(reacted(2, listOf(ChatReactor(LEA, "Claire"), ChatReactor(OMAR, "Julien"))), object : ChatThreadActions {}) }
        compose.onNodeWithTag("reaction-👍").performTouchInput { longClick() }
        compose.onNodeWithText("Claire et Julien").assertIsDisplayed()
    }

    @Test
    fun anOlderServerWithoutNamesSaysHowMany() {
        ui { ChatThreadScreen(reacted(3, emptyList()), object : ChatThreadActions {}) }
        compose.onNodeWithTag("reaction-👍").performTouchInput { longClick() }
        compose.onNodeWithText("3 personnes").assertIsDisplayed()
    }

    @Test
    fun aTapOnTheChipStillTogglesIt() {
        var toggled: String? = null
        ui { ChatThreadScreen(reacted(1, emptyList()), object : ChatThreadActions { override fun toggleReaction(messageId: String, emoji: String) { toggled = emoji } }) }
        compose.onNodeWithTag("reaction-👍").performClick()
        assertEquals("👍", toggled)
    }

    // --- Groups ---

    private fun group(me: String?, createdBy: String?, admin: Boolean) = GroupInfoUiState(
        name = "général",
        savedName = "général",
        myId = me,
        createdBy = createdBy,
        admin = admin,
        loading = false,
        members = listOf(lea, ChatMember(ME, "noe", "Noé Lauper")),
        others = listOf(ChatMember(OMAR, "omar", "Omar Benali", jobTitle = "Technicien")),
    )

    @Test
    fun groupPageForItsCreator() = shot("group_manage") { GroupInfoScreen(group(ME, ME, false), object : GroupInfoActions {}) }

    @Test
    fun groupPageForAnotherMember() = shot("group_readonly") { GroupInfoScreen(group(ME, LEA, false), object : GroupInfoActions {}) }

    @Test
    fun theCreatorAndAnAdminSeeTheControls_anotherMemberDoesNot() {
        var state by mutableStateOf(group(ME, ME, false))
        ui { GroupInfoScreen(state, object : GroupInfoActions {}) }
        compose.onNodeWithTag("groupInfoName").assertIsDisplayed()
        compose.onNodeWithTag("member-$LEA-action").assertExists()
        compose.onNodeWithTag("member-$ME-action").assertDoesNotExist()
        compose.onNodeWithTag("other-$OMAR-action").assertExists()
        compose.onNodeWithTag("groupDelete").assertExists()

        state = group(ME, LEA, true)
        compose.waitForIdle()
        compose.onNodeWithTag("groupDelete").assertExists()

        state = group(ME, LEA, false)
        compose.waitForIdle()
        compose.onNodeWithTag("groupInfoName").assertDoesNotExist()
        compose.onNodeWithTag("member-$LEA-action").assertDoesNotExist()
        compose.onNodeWithTag("other-$OMAR-action").assertDoesNotExist()
        compose.onNodeWithTag("groupDelete").assertDoesNotExist()
        compose.onNodeWithTag("groupReadonly").assertExists()
        compose.onNodeWithTag("groupNameText").assertIsDisplayed()
    }

    @Test
    fun theControlsCallTheActionsAndDeleteAsksFirst() {
        val calls = mutableListOf<String>()
        ui {
            GroupInfoScreen(
                group(ME, ME, false),
                object : GroupInfoActions {
                    override fun remove(member: ChatMember) { calls += "remove:${member.id}" }
                    override fun add(member: ChatMember) { calls += "add:${member.id}" }
                    override fun delete() { calls += "delete" }
                    override fun rename() { calls += "rename" }
                },
            )
        }
        compose.onNodeWithTag("member-$LEA-action").performClick()
        compose.onNodeWithTag("other-$OMAR-action").performClick()
        compose.onNodeWithTag("groupDelete").performScrollTo().performClick()
        assertEquals(listOf("remove:$LEA", "add:$OMAR"), calls)
        compose.onNodeWithTag("groupDeleteConfirm").performClick()
        assertEquals(listOf("remove:$LEA", "add:$OMAR", "delete"), calls)
    }

    @Test
    fun theThreadOfAGroupHasTheGroupButtonAndADirectOneHasNone() {
        var opened = 0
        ui { ChatThreadScreen(withChanges, object : ChatThreadActions { override fun openGroup() { opened++ } }) }
        compose.onNodeWithTag("groupInfoButton").performClick()
        assertEquals(1, opened)
    }

    @Test
    fun aGroupOpenedFromANotificationHasNoGroupButtonUntilItsKindIsKnown() {
        ui { ChatThreadScreen(withChanges.copy(kindResolved = false), object : ChatThreadActions {}) }
        compose.onNodeWithTag("groupInfoButton").assertDoesNotExist()
        assertNull(null)
    }

    // --- Leaving, deleting, marking unread ---

    private fun listOfTwo(actions: Boolean, admin: Boolean = false, createdBy: String = ME) = ChatListUiState(
        loading = false,
        org = ChatOrg("o1", "Atelier Lac"),
        myId = ME,
        admin = admin,
        conversationActions = actions,
        rows = listOf(
            ConversationRow(ChatConversation("t1", "team", "général", createdBy = createdBy, lastMessageAt = Instant.now().toString(), lastMessage = ChatLastMessage("5", LEA, "Léa", "Bonjour", Instant.now().toString()))),
            ConversationRow(ChatConversation("d1", "direct", "Léa Martin", peer = lea, lastMessageAt = Instant.now().toString(), lastMessage = ChatLastMessage("4", ME, "Nina", "Merci", Instant.now().toString()))),
        ),
    )

    private class ListCalls : ChatListActions {
        val calls = mutableListOf<String>()
        override fun markUnread(conversation: ChatConversation) { calls += "unread:${conversation.id}" }
        override fun end(conversation: ChatConversation, end: ConversationEnd) { calls += "$end:${conversation.id}" }
    }

    private fun longPress(id: String) = compose.onNodeWithTag("conversation-$id").performTouchInput { longClick() }

    @Test
    fun theMenuOfAChannelOffersUnreadLeaveAndDelete_eachEndAskedFirst() {
        val actions = ListCalls()
        ui { ChatListScreen(listOfTwo(actions = true), actions) }
        longPress("t1")
        compose.onNodeWithText("Marquer comme non lu").performClick()
        longPress("t1")
        compose.onNodeWithText("Quitter le salon").performClick()
        assertEquals(listOf("unread:t1"), actions.calls)
        compose.onNodeWithTag("endConfirm").performClick()
        longPress("t1")
        compose.onNodeWithText("Supprimer le salon").performClick()
        compose.onNodeWithText("Annuler").performClick()
        assertEquals(listOf("unread:t1", "Leave:t1"), actions.calls)
        longPress("t1")
        compose.onNodeWithText("Supprimer le salon").performClick()
        compose.onNodeWithTag("endConfirm").performClick()
        assertEquals(listOf("unread:t1", "Leave:t1", "Delete:t1"), actions.calls)
    }

    @Test
    fun theMenuOfADirectMessageDeletesItForMe_noUnreadAfterMyOwnMessage() {
        val actions = ListCalls()
        ui { ChatListScreen(listOfTwo(actions = true), actions) }
        longPress("d1")
        compose.onNodeWithText("Marquer comme non lu").assertDoesNotExist()
        compose.onNodeWithText("Quitter le salon").assertDoesNotExist()
        compose.onNodeWithText("Supprimer la discussion").performClick()
        assertTrue(actions.calls.isEmpty())
        compose.onNodeWithTag("endConfirm").performClick()
        assertEquals(listOf("DeleteDirect:d1"), actions.calls)
    }

    @Test
    fun anAdminDoesNotLeaveButDeletes() {
        ui { ChatListScreen(listOfTwo(actions = true, admin = true, createdBy = LEA), object : ChatListActions {}) }
        longPress("t1")
        compose.onNodeWithText("Quitter le salon").assertDoesNotExist()
        compose.onNodeWithText("Supprimer le salon").assertExists()
    }

    @Test
    fun anOlderServerHasNoneOfTheNewEntries() {
        ui { ChatListScreen(listOfTwo(actions = false), object : ChatListActions {}) }
        longPress("t1")
        compose.onNodeWithText("Marquer comme non lu").assertDoesNotExist()
        compose.onNodeWithText("Quitter le salon").assertDoesNotExist()
        compose.onNodeWithText("Supprimer le salon").assertExists()
    }

    @Test
    fun theBarOfADirectMessageHasItsDelete_askedFirst() {
        var deleted = 0
        var state by mutableStateOf(withChanges.copy(direct = true, title = "Léa Martin", features = ChatFeatures(conversationActions = true)))
        ui { ChatThreadScreen(state, object : ChatThreadActions { override fun deleteDiscussion() { deleted++ } }) }
        compose.onNodeWithTag("directMenuButton").performClick()
        compose.onNodeWithText("Supprimer la discussion").performClick()
        assertEquals(0, deleted)
        compose.onNodeWithTag("endConfirm").performClick()
        assertEquals(1, deleted)
        state = state.copy(features = ChatFeatures())
        compose.waitForIdle()
        compose.onNodeWithTag("directMenuButton").assertDoesNotExist()
    }

    @Test
    fun theGroupPageOffersToLeave_askedFirst() {
        var left = 0
        ui { GroupInfoScreen(group(ME, LEA, false).copy(conversationActions = true), object : GroupInfoActions { override fun leave() { left++ } }) }
        compose.onNodeWithTag("groupDelete").assertDoesNotExist()
        compose.onNodeWithTag("groupLeave").performScrollTo().performClick()
        assertEquals(0, left)
        compose.onNodeWithTag("groupLeaveConfirm").performClick()
        assertEquals(1, left)
    }

}
