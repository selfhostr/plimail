package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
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
        AccountChip(ACCOUNT_A, "NO", 0xFF7DA9FF),
        AccountChip(ACCOUNT_B, "HE", 0xFF2FD17C),
        AccountChip("c", "AD", 0xFFF2B033),
        AccountChip("d", "LA", 0xFFC9A8FF),
    )

    private fun item(
        id: String,
        sender: String,
        time: ListTime,
        subject: String,
        preview: String?,
        today: Boolean,
        unread: Boolean = false,
        count: Int = 1,
        starred: Boolean = false,
        attachments: Boolean = false,
        color: Long? = 0xFF7DA9FF,
    ) = MessageItem(id, null, sender, subject, preview, time, today, unread, starred, attachments, count, color)

    private val rows = listOf(
        item("1", "Camille Rochat", ListTime.Clock("10:42"), "Réunion de jeudi", "Bonjour, je vous propose de décaler à 14 h…", true, unread = true, count = 3),
        item("2", "Banque Raiffeisen", ListTime.Clock("09:15"), "Votre relevé de novembre", "Votre relevé est disponible dans l’e-banking.", true, unread = true, attachments = true, color = 0xFF2FD17C),
        item("3", "Léa Martin", ListTime.Clock("08:03"), "Re: Photos du week-end", "Merci ! Je vous envoie le reste ce soir.", true, starred = true),
        item("4", "Swiss Post", ListTime.Clock("07:30"), "Votre colis arrive demain", "Suivi de l’envoi 99.00.1234…", true, color = 0xFFF2B033),
        item("5", "GitHub", ListTime.Yesterday, "[selfhostr/plimail] PR #430 prête", "Theroxat a demandé votre relecture.", false),
        item("6", "Mathieu", ListTime.Day("Lun."), "Contrat QR code poussé", null, false),
    )

    private val inbox = InboxUiState(accounts = accounts, rows = rows, endReached = true)

    @Test
    fun inbox() = shot("inbox") { InboxScreen(inbox, object : InboxActions {}) }

    @Test
    fun inboxFolder() = shot("inbox_folder") {
        InboxScreen(
            inbox.copy(
                title = InboxTitle.Folder(FolderKind.Inbox),
                selectedAccount = ACCOUNT_A,
                rows = rows.map { it.copy(accountColor = null) },
                notice = Notice.SyncLimited,
            ),
            object : InboxActions {},
        )
    }

    @Test
    fun inboxSelection() = shot("inbox_selection") {
        InboxScreen(inbox.copy(selection = setOf("1", "3")), object : InboxActions {})
    }

    @Test
    fun inboxEmpty() = shot("inbox_empty") { InboxScreen(InboxUiState(accounts = accounts.take(1)), object : InboxActions {}) }

    @Test
    fun mailboxes() = shot("mailboxes") {
        fun f(path: String, kind: FolderKind, unread: Int = 0, depth: Int = 0) = FolderItem(path, kind, unread, depth, true)
        MailboxesScreen(
            MailboxesUiState(
                unreadTotal = 5,
                loading = false,
                current = Mailbox.Unified,
                sections = listOf(
                    AccountSection(
                        accounts[0], "noe@exemple.ch", error = false,
                        folders = listOf(
                            f("INBOX", FolderKind.Inbox, 3), f("Drafts", FolderKind.Drafts), f("Sent", FolderKind.Sent),
                            f("Archive", FolderKind.Archive), f("Trash", FolderKind.Trash),
                            f("Projets", FolderKind.Other("Projets")), f("Projets/2026", FolderKind.Other("2026"), 1, depth = 1),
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
            ),
            object : MailboxesActions {},
        )
    }
}
