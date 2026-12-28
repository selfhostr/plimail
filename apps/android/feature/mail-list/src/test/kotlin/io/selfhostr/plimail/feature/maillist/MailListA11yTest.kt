package io.selfhostr.plimail.feature.maillist

import androidx.compose.ui.test.junit4.createComposeRule
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.testing.AtFontScale
import io.selfhostr.plimail.core.testing.assertAccessible
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The list with the system font at its largest: every control is named, big enough and not cut off. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class MailListA11yTest {
    @get:Rule
    val compose = createComposeRule()

    private val accounts = listOf(
        AccountChip(ACCOUNT_A, "NO", 0xFF7DA9FF),
        AccountChip(ACCOUNT_B, "HE", 0xFF2FD17C),
    )

    private fun row(id: String, unread: Boolean = false) =
        MessageItem(id, null, "Camille Rochat", "Réunion de jeudi", "Bonjour…", ListTime.Clock("10:42"), true, unread, false, true, 1, 0xFF7DA9FF)

    private val inbox = InboxUiState(accounts = accounts, rows = listOf(row("1", unread = true), row("2")), endReached = true)

    private fun check(state: InboxUiState) {
        compose.setContent { PlimailTheme { AtFontScale { InboxScreen(state, object : InboxActions {}) } } }
        compose.assertAccessible()
    }

    @Test
    fun inbox() = check(inbox)

    @Test
    fun selection() = check(inbox.copy(selection = setOf("1", "2")))

    @Test
    fun empty() = check(InboxUiState(accounts = accounts.take(1)))
}
