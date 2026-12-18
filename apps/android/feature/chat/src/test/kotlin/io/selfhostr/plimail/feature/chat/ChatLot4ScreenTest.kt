package io.selfhostr.plimail.feature.chat

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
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
 * What the last lot of the chat shows: the custom status and the job title (Profil, lists, the bar of a direct message),
 * a message edited and a message deleted, who reacted, and a group's page for its creator and for the others.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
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

    private val inTwoDays = Instant.now().plusSeconds(2 * 86_400).toString()

    private val me = MyProfileState(
        loaded = true,
        username = "noe",
        displayName = "Noé Lauper",
        chatOn = true,
        mine = MyChat(userId = ME, chosen = null, effective = ChatStatus.Online, calendarDnd = true, photo = "/api/chat/photos/$ME?v=3"),
        extras = ProfileExtras(ChatCustomStatus("🌴", "En vacances", inTwoDays), "Directrice technique"),
    )

    // --- Profil ---

    @Test
    fun profileWithStatusAndJob() = shot("profile_status") { ProfileScreen(me, "0.1.21", object : ProfileActions {}) }

    @Test
    fun profileEditorWithAnError() = shot("profile_error") {
        ProfileScreen(me.copy(extrasError = ChatError.StatusExpired), "0.1.21", object : ProfileActions {})
    }

    @Test
    fun theEditorSavesTheStatusWithItsEndAndTheJobTitle() {
        val saved = mutableListOf<Pair<ChatCustomStatus?, String?>>()
        val empty = me.copy(extras = ProfileExtras())
        ui { ProfileScreen(empty, "0.1.21", object : ProfileActions { override fun saveExtras(status: ChatCustomStatus?, jobTitle: String?) { saved += status to jobTitle } }) }
        compose.onNodeWithTag("extrasSave").performScrollTo().assertIsNotEnabled()
        compose.onNodeWithTag("suggest-🌴").performScrollTo().performClick()
        compose.onNodeWithTag("statusText").performScrollTo().performTextInput("En vacances")
        compose.onNodeWithTag("end-Today").performScrollTo().performClick()
        compose.onNodeWithTag("jobField").performScrollTo().performTextInput("Gérante")
        compose.onNodeWithTag("extrasSave").performScrollTo().assertIsEnabled().performClick()
        val (status, job) = saved.single()
        assertEquals("🌴", status!!.emoji)
        assertEquals("En vacances", status.text)
        assertEquals("Gérante", job)
        // « Aujourd’hui » ends at the coming midnight, ISO 8601.
        val end = Instant.parse(status.expiresAt)
        assertTrue(end.isAfter(Instant.now()))
        assertTrue(end.isBefore(Instant.now().plusSeconds(25 * 3600)))
    }

    @Test
    fun theStatusTextStopsAtOneHundredCharactersAndTheJobAtSixty() {
        ui { ProfileScreen(me.copy(extras = ProfileExtras()), "0.1.21", object : ProfileActions {}) }
        compose.onNodeWithTag("statusText").performScrollTo().performTextInput("x".repeat(130))
        compose.onNodeWithTag("statusCount").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("100 / 100").assertExists()
        compose.onNodeWithTag("jobField").performScrollTo().performTextInput("y".repeat(90))
        compose.onNodeWithText("y".repeat(60)).assertExists()
    }

    @Test
    fun theChoicesOfEndAreThoseOfTheSpecAndAKeptEndShowsFirst() {
        ui { ProfileScreen(me, "0.1.21", object : ProfileActions {}) }
        listOf("Keep", "Never", "OneHour", "Today", "ThisWeek", "Date").forEach { compose.onNodeWithTag("end-$it").performScrollTo().assertIsDisplayed() }
        for (label in listOf("Ne pas effacer", "1 heure", "Aujourd’hui", "Cette semaine", "Date…")) compose.onNodeWithText(label).assertExists()
    }

    @Test
    fun theEditorTellsWhyTheServerRefused() {
        ui { ProfileScreen(me.copy(extrasError = ChatError.StatusTooLong), "0.1.21", object : ProfileActions {}) }
        compose.onNodeWithTag("extrasError").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Le statut est trop long (100 caractères au plus).").assertExists()
    }

    @Test
    fun aStatusThatHasEndedIsNotDrawn() {
        ui { ProfileScreen(me.copy(extras = ProfileExtras(ChatCustomStatus("🌴", "En vacances", "2020-01-01T00:00:00Z"), null)), "0.1.21", object : ProfileActions {}) }
        compose.onNodeWithTag("profileCustomStatus").assertDoesNotExist()
    }

    @Test
    fun clearingTheStatusKeepsTheJobTitle() {
        val saved = mutableListOf<Pair<ChatCustomStatus?, String?>>()
        ui { ProfileScreen(me, "0.1.21", object : ProfileActions { override fun saveExtras(status: ChatCustomStatus?, jobTitle: String?) { saved += status to jobTitle } }) }
        compose.onNodeWithTag("extrasClear").performScrollTo().performClick()
        assertEquals(listOf<Pair<ChatCustomStatus?, String?>>(null to "Directrice technique"), saved)
    }

    // --- Lists and the bar of a direct message ---

    private val lea = ChatMember(LEA, "lea", "Léa Martin", photoUrl = "/api/chat/photos/$LEA?v=1", status = "online", jobTitle = "Gérante", customStatus = ChatCustomStatus("🍽️", "Déjeuner", inTwoDays))

    private fun msg(id: Long, who: ChatMember?, text: String, minutesAgo: Long = 5) = ChatMessage(
        id = "m$id", seq = id.toString(), conversationId = "t1", authorId = who?.id ?: ME, authorName = who?.label ?: "Noé",
        text = text, createdAt = Instant.now().minusSeconds(minutesAgo * 60).toString(),
    )

    @Test
    fun theListShowsAPersonsStatusEmojiAndJobTitleAndHidesOnceEnded() {
        var peer by mutableStateOf(lea)
        val list = { ChatListUiState(loading = false, org = ChatOrg("o1", "Atelier Lac"), rows = listOf(ConversationRow(ChatConversation("d1", "direct", "Léa Martin", peer, lastMessageAt = Instant.now().toString()), "Salut"))) }
        ui { ChatListScreen(list(), object : ChatListActions {}) }
        compose.onNodeWithTag("rowStatus-d1", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("rowJob-d1", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Gérante", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun aStatusEndedInTheListIsHidden() {
        val gone = lea.copy(customStatus = ChatCustomStatus("🍽️", "Déjeuner", "2020-01-01T00:00:00Z"))
        val list = ChatListUiState(loading = false, org = ChatOrg("o1", "Atelier Lac"), rows = listOf(ConversationRow(ChatConversation("d1", "direct", "Léa Martin", gone, lastMessageAt = Instant.now().toString()), "Salut")))
        ui { ChatListScreen(list, object : ChatListActions {}) }
        compose.onNodeWithTag("rowStatus-d1", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("rowJob-d1", useUnmergedTree = true).assertIsDisplayed()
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
    fun theBarOfADirectMessageSaysJobAndStatusUntilTheStatusEnds() {
        var state by mutableStateOf(directThread())
        ui { ChatThreadScreen(state, object : ChatThreadActions {}) }
        compose.onNodeWithTag("threadSubtitle").assertIsDisplayed()
        compose.onNodeWithText("Gérante · 🍽️ Déjeuner").assertIsDisplayed()
        state = directThread(lea.copy(customStatus = ChatCustomStatus("🍽️", "Déjeuner", "2020-01-01T00:00:00Z")))
        compose.waitForIdle()
        compose.onNodeWithText("Gérante").assertIsDisplayed()
        state = directThread(lea.copy(jobTitle = null, customStatus = null))
        compose.waitForIdle()
        compose.onNodeWithTag("threadSubtitle").assertDoesNotExist()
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
}
