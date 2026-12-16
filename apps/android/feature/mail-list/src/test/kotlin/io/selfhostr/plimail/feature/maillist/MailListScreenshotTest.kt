package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.LabelOption
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** JVM screenshots of the mail list and the mailboxes, light and dark, with the mockups' sample data. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w390dp-h844dp-xxhdpi")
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
            inbox.copy(title = InboxTitle.Account("Noé"), selectedAccount = ACCOUNT_A, stale = true, notice = Notice.SyncLimited),
            object : InboxActions {},
        )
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

    @Test
    fun mailboxes() = shot("mailboxes") {
        fun f(path: String, kind: FolderKind, unread: Int = 0) = FolderItem(path, kind, unread, 0, true)
        MailboxesScreen(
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
                            f("Projets", FolderKind.Other("Projets"), 1),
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
            ),
            object : MailboxesActions {},
        )
    }
}
