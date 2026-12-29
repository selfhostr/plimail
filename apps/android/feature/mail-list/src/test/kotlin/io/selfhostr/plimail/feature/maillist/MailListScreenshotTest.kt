package io.selfhostr.plimail.feature.maillist

import androidx.compose.ui.test.assert
import androidx.compose.ui.test.hasContentDescription
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.assertHasClickAction
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import io.selfhostr.plimail.core.designsystem.LocalProfileEntry
import io.selfhostr.plimail.core.designsystem.ProfileEntry
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.captureScreenRoboImage
import io.selfhostr.plimail.core.designsystem.LabelOption
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import io.selfhostr.plimail.core.designsystem.LocalShellChrome
import io.selfhostr.plimail.core.designsystem.LocalToastSpace
import io.selfhostr.plimail.core.designsystem.ShellChrome
import io.selfhostr.plimail.core.designsystem.ToastSpace
import io.selfhostr.plimail.core.ui.ActionToastHost
import io.selfhostr.plimail.core.ui.ToastText
import io.selfhostr.plimail.core.ui.UndoCenter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** JVM screenshots of the mail list and the mailboxes, light and dark, with the mockups' sample data. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class MailListScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/mail_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/mail_${name}_dark.png")
    }

    /** The whole screen, the dialogs and sheets in their own windows included. */
    @OptIn(ExperimentalRoborazziApi::class)
    private fun screen(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/mail_${name}_light.png")
        dark = true
        compose.waitForIdle()
        captureScreenRoboImage("build/outputs/roborazzi/mail_${name}_dark.png")
    }

    private val accounts = listOf(
        AccountChip(ACCOUNT_A, "NO", 0xFF7DA9FF, "Noé"),
        AccountChip(ACCOUNT_B, "HE", 0xFF2FD17C, "Hello"),
        AccountChip("c", "AD", 0xFFF2B033, "Admin"),
    )

    private fun item(
        id: String,
        sender: String,
        time: ListTime,
        subject: String,
        preview: String?,
        unread: Boolean = false,
        count: Int = 1,
        starred: Boolean = false,
        attachments: Boolean = false,
        account: String = ACCOUNT_A,
        to: Boolean = false,
    ) = MessageItem(
        id, null, sender, subject, preview, time, today = true, unread = unread, starred = starred, attachments = attachments,
        count = count, accountColor = null, toRecipients = to, accountId = account,
    )

    private val rows = listOf(
        item("1", "Camille Rochat", ListTime.Clock("10:42"), "Réunion de jeudi", "Bonjour, je vous propose de décaler à 14 h…", unread = true, count = 3),
        item("2", "Banque Raiffeisen", ListTime.Clock("09:15"), "Votre relevé de novembre", "Votre relevé est disponible dans l’e-banking.", unread = true, attachments = true, account = ACCOUNT_B),
        item("3", "Léa Martin", ListTime.Clock("08:03"), "Re: Photos du week-end", "Merci ! Je vous envoie le reste ce soir.", starred = true),
        item("4", "Mathieu, Sophie +2", ListTime.Yesterday, "Ordre du jour", "Voici les points pour lundi.", to = true),
        item("5", "GitHub", ListTime.Day("Lun."), "[selfhostr/plimail] PR #430 prête", "Alex a demandé votre relecture.", account = ACCOUNT_B),
        item("6", "Swiss Post", ListTime.Day("12 nov."), "Votre colis arrive demain", "Suivi de l’envoi 99.00.1234…"),
    )

    private val inbox = InboxUiState(accounts = accounts, rows = rows, endReached = true, title = InboxTitle.Unified)


    /** The app's avatar button, drawn without the chat: a round initial on the greys of the contacts list. */
    private fun profileEntry(onOpen: () -> Unit = {}) = ProfileEntry("Mon profil", onOpen) { size ->
        Box(Modifier.size(size.dp).clip(CircleShape).background(PlimailTheme.colors.selected), contentAlignment = Alignment.Center) {
            Text("N", style = TextStyle(fontSize = (size * 0.38f).sp, fontWeight = FontWeight.SemiBold), color = PlimailTheme.colors.ink)
        }
    }

    @Test
    fun inboxHeaderHasTheProfileButton() {
        shot("inbox_profile") { CompositionLocalProvider(LocalProfileEntry provides profileEntry()) { InboxScreen(inbox, object : InboxActions {}) } }
    }

    /** As Agenda and Messagerie: the button, then « Courrier » at 22 sp on the same line, the capsule under them. */
    @Test
    fun theTitleRowHasTheButtonThenCourrierAboveTheCapsule() {
        compose.setContent { PlimailTheme { CompositionLocalProvider(LocalProfileEntry provides profileEntry()) { InboxScreen(inbox, object : InboxActions {}) } } }
        val button = compose.onNodeWithTag("profileButton").fetchSemanticsNode().boundsInRoot
        val title = compose.onNodeWithText("Courrier").fetchSemanticsNode().boundsInRoot
        val capsule = compose.onNodeWithTag("mailboxesButton").fetchSemanticsNode().boundsInRoot
        assertTrue(button.right <= title.left + 1f)
        assertEquals(button.center.y, title.center.y, 2f)
        assertTrue(capsule.top >= button.bottom - 1f)
    }

    @Test
    fun theProfileButtonOpensProfilAndInboxHasNoReglagesEntry() {
        var opened = 0
        compose.setContent {
            PlimailTheme { CompositionLocalProvider(LocalProfileEntry provides profileEntry { opened++ }) { InboxScreen(inbox, object : InboxActions {}) } }
        }
        compose.onNodeWithTag("profileButton").assertIsDisplayed().assertHasClickAction().assertHeightIsAtLeast(48.dp).assertWidthIsAtLeast(48.dp).performClick()
        assertEquals(1, opened)
        assertEquals(0, compose.onAllNodesWithText("Réglages").fetchSemanticsNodes().size)
    }

    /** Réglages moved to Profil: the Boîtes page no longer has a row for it. */
    @Test
    fun mailboxesHaveNoReglagesRow() {
        compose.setContent { PlimailTheme { MailboxesScreen(mailboxesState(), object : MailboxesActions {}) } }
        assertEquals(0, compose.onAllNodesWithText("Réglages").fetchSemanticsNodes().size)
    }

    @Test
    fun inbox() = shot("inbox") { InboxScreen(inbox, object : InboxActions {}) }

    /** Réglages > Apparence > Format de l'heure on 12 hours: "10:42 AM" on today's rows. */
    @Test
    fun inboxTwelveHour() {
        shot("inbox_12h") {
            androidx.compose.runtime.CompositionLocalProvider(io.selfhostr.plimail.core.ui.LocalTimeFormat provides io.selfhostr.plimail.core.ui.TimeFormat.TwelveHour) {
                InboxScreen(inbox, object : InboxActions {})
            }
        }
        compose.onNodeWithText("10:42 AM", useUnmergedTree = true).assertExists()
    }

    @Test
    fun inboxAccount() = shot("inbox_account") {
        InboxScreen(
            inbox.copy(title = InboxTitle.Account(accounts[0]), stale = true, notice = Notice.SyncLimited),
            object : InboxActions {},
        )
    }

    @Test
    fun inboxFolder() = shot("inbox_folder") { InboxScreen(inbox.copy(title = InboxTitle.Folder(FolderKind.Sent, accounts[1])), object : InboxActions {}) }

    @Test
    fun theOtherMailboxesAreOfferedInAllMailboxesOnly() {
        var title by mutableStateOf<InboxTitle>(InboxTitle.Unified)
        compose.setContent { PlimailTheme { InboxScreen(inbox.copy(title = title), object : InboxActions {}) } }
        compose.onNodeWithText("Toutes").assertIsDisplayed()
        compose.onNodeWithText("Hello").assertIsDisplayed()
        for (inside in listOf(InboxTitle.Account(accounts[0]), InboxTitle.Folder(FolderKind.Sent, accounts[0]), InboxTitle.Promotions)) {
            title = inside
            compose.waitForIdle()
            compose.onNodeWithText("Toutes").assertDoesNotExist()
            compose.onNodeWithText("Hello").assertDoesNotExist()
        }
    }

    @Test
    fun aMailboxSaysItsInboxAndItsNameAFolderOnlyItsOwnName() {
        var title by mutableStateOf<InboxTitle>(InboxTitle.Account(accounts[0]))
        compose.setContent { PlimailTheme { InboxScreen(inbox.copy(title = title), object : InboxActions {}) } }
        compose.onNodeWithTag("place").assert(hasContentDescription("Boîte de réception, Noé"))
        title = InboxTitle.Folder(FolderKind.Sent, accounts[0])
        compose.waitForIdle()
        compose.onNodeWithTag("place").assert(hasContentDescription("Envoyés, Noé"))
    }

    @Test
    fun inboxSelection() = shot("inbox_selection") {
        InboxScreen(inbox.copy(selection = setOf("1", "3"), canMarkAll = true), object : InboxActions {})
    }

    @Test
    fun inboxEmpty() = shot("inbox_empty") { InboxScreen(InboxUiState(accounts = accounts.take(1)), object : InboxActions {}) }

    @Test
    fun search() = shot("search") {
        SearchScreen(
            SearchUiState(
                query = "facture", results = rows.take(3), accounts = accounts, recents = listOf("loyer", "billets de train"),
                within = SearchIn.All, withinOptions = listOf(SearchIn.Folder, SearchIn.Account, SearchIn.All),
            ),
            onBack = {}, onQuery = {}, onSubmit = {}, onFilter = {}, onRecent = {}, onOpen = {},
        )
    }

    private fun f(path: String, kind: FolderKind, unread: Int = 0) = FolderItem(path, kind, unread, 0, true)

    private val projets = FolderItem("Projets", FolderKind.Other("Projets"), 1, 0, true)

    @Test
    fun mailboxes() = shot("mailboxes") { MailboxesScreen(mailboxesState(), object : MailboxesActions {}) }

    /** The name card over the screen and its scrim, drawn in the root (see [NameCard]). */
    @Composable
    private fun nameOver(name: FolderManage.Name) {
        Box(Modifier.fillMaxSize()) {
            MailboxesScreen(mailboxesState(), object : MailboxesActions {})
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.32f)).padding(24.dp), contentAlignment = Alignment.Center) {
                NameCard(name, object : MailboxesActions {})
            }
        }
    }

    @Test
    fun mailboxesNewFolder() = shot("mailboxes_new_folder") { nameOver(FolderManage.Name(ACCOUNT_A, parent = projets)) }

    @Test
    fun mailboxesNameTaken() = shot("mailboxes_name_taken") {
        nameOver(FolderManage.Name(ACCOUNT_A, rename = projets, error = FolderNameError.Exists))
    }

    @Test
    fun mailboxesDeleteFolder() = screen("mailboxes_delete_folder") {
        MailboxesScreen(mailboxesState(manage = FolderManage.Delete(ACCOUNT_A, projets, subfolders = 2)), object : MailboxesActions {})
    }

    @Test
    fun mailboxesMoveFolder() = screen("mailboxes_move_folder") {
        MailboxesScreen(
            mailboxesState(
                manage = FolderManage.Move(
                    ACCOUNT_A, "noe@exemple.ch", FolderItem("Projets/2026", FolderKind.Other("2026"), 0, 1, true),
                    listOf(
                        MoveChoice(null, null, 0), MoveChoice("INBOX", FolderKind.Inbox, 0), MoveChoice("Archive", FolderKind.Archive, 0),
                        MoveChoice("Clients", FolderKind.Other("Clients"), 0), MoveChoice("Clients/Suisse", FolderKind.Other("Suisse"), 1),
                    ),
                ),
            ),
            object : MailboxesActions {},
        )
    }

    @Test
    fun mailboxesMoved() = shot("mailboxes_moved") {
        MailboxesScreen(mailboxesState(notice = MailboxesNotice.FolderMoved(FolderKind.Other("2026")) {}), object : MailboxesActions {})
    }

    @Test
    fun mailboxesFolderRefused() = shot("mailboxes_folder_refused") {
        MailboxesScreen(mailboxesState(notice = MailboxesNotice.FolderFailed(FolderFailure.Protected)), object : MailboxesActions {})
    }

    private fun mailboxesState(manage: FolderManage? = null, notice: MailboxesNotice? = null) =
        MailboxesUiState(
            unreadTotal = 5,
            loading = false,
            current = Mailbox.Folder(ACCOUNT_A, "INBOX"),
            sections = listOf(
                AccountSection(
                    accounts[0], "noe@exemple.ch", error = false,
                    folders = listOf(
                        f("INBOX", FolderKind.Inbox, 3), f("Drafts", FolderKind.Drafts), f("Sent", FolderKind.Sent),
                        f("Archive", FolderKind.Archive), f("Junk", FolderKind.Junk), f("Trash", FolderKind.Trash),
                        projets,
                    ),
                    hidden = listOf(f("Vieux", FolderKind.Other("Vieux")), f("Listes", FolderKind.Other("Listes"))),
                    showHidden = false, loading = false,
                ),
                AccountSection(
                    accounts[1], "hello@exemple.ch", error = true,
                    folders = listOf(f("INBOX", FolderKind.Inbox, 2), f("Sent", FolderKind.Sent)),
                    hidden = emptyList(), showHidden = false, loading = false,
                ),
            ),
            labels = listOf(LabelOption("l1", "Factures", 0xFFFF8800), LabelOption("l2", "Travail", 0xFF3366FF)),
            manage = manage,
            notice = notice,
        )

    /**
     * The app's toast over the list (as `MainActivity`): above the bar, in the floating button's place (the
     * button steps aside), the ring of « Annuler » a quarter gone. [folded]: the list read downward, the bar gone.
     */
    private fun toastShot(name: String, folded: Boolean = false, undo: Boolean = true) {
        var dark by mutableStateOf(false)
        val center = UndoCenter(CoroutineScope(Dispatchers.Unconfined), windowMs = 6_000)
        val chrome = ShellChrome()
        compose.mainClock.autoAdvance = false
        compose.setContent {
            PlimailTheme(dark = dark) {
                CompositionLocalProvider(LocalShellChrome provides chrome, LocalToastSpace provides remember { ToastSpace() }) {
                    Box(Modifier.fillMaxSize()) {
                        InboxScreen(inbox, object : InboxActions {})
                        ActionToastHost(center)
                    }
                }
            }
        }
        compose.mainClock.advanceTimeBy(500)
        // Once the list has said it is at the top: read downward, the bar slides away.
        if (folded) chrome.scrolledDown = true
        if (undo) {
            center.offer(ToastText(R.string.mail_done_trashed_one)) {}
        } else {
            center.inform(ToastText(R.string.mail_error_no_trash))
        }
        compose.mainClock.advanceTimeBy(1_500)
        captureScreenRoboImage("build/outputs/roborazzi/mail_${name}_light.png")
        dark = true
        compose.mainClock.advanceTimeBy(32)
        captureScreenRoboImage("build/outputs/roborazzi/mail_${name}_dark.png")
    }

    @Test
    fun inboxToast() = toastShot("inbox_toast")

    @Test
    fun inboxToastBarFolded() = toastShot("inbox_toast_folded", folded = true)

    @Test
    fun inboxToastNotice() = toastShot("inbox_toast_notice", undo = false)
}
