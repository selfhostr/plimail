package io.selfhostr.plimail.feature.maillist

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.data.toggleFolder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The tree of « Boîtes » on screen, with the mockup's sample data. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class FolderMenuTest {
    @get:Rule
    val compose = createComposeRule()

    private fun f(path: String, unread: Int = 0, kind: FolderKind? = null, selectable: Boolean = true) =
        FolderItem(path, kind ?: FolderKind.Other(path.substringAfterLast('/')), unread, path.count { it == '/' }, selectable)

    private fun standard(inbox: Int) = listOf(
        f("INBOX", inbox, FolderKind.Inbox), f("Drafts", kind = FolderKind.Drafts), f("Sent", kind = FolderKind.Sent),
        f("Archive", kind = FolderKind.Archive), f("Junk", kind = FolderKind.Junk), f("Trash", kind = FolderKind.Trash),
    )

    private val admin = standard(6) + listOf(
        "Clients", "Clients/Atelier Durand", "Clients/Atelier Durand/Contrats", "Clients/Atelier Durand/Factures",
        "Clients/Atelier Durand/Factures/2025", "Clients/Atelier Durand/Factures/2026", "Clients/Boulangerie Rey",
        "Clients/Garage Weber", "Clients/Garage Weber/Devis", "Comptabilité", "Comptabilité/2025", "Fournisseurs",
        "Fournisseurs/Hébergement", "Projets", "Projets/Site web",
    ).map { f(it, if (it == "Clients/Atelier Durand/Factures/2026") 1 else 0) }

    private fun section(id: String, color: Long, email: String, folders: List<FolderItem>) = AccountSection(
        AccountChip(id, "AA", color, email), email, error = false, folders = folders, hidden = emptyList(),
        showHidden = false, loading = false, open = false,
    )

    private var state by mutableStateOf(
        MailboxesUiState(
            unreadTotal = 12,
            loading = false,
            newsletters = true,
            sections = listOf(
                section("a", 0xFF2B4A7F, "alex@example.org", standard(4)),
                section("b", 0xFF34743F, "contact@example.org", standard(2)),
                section("c", 0xFF8A5A1F, "admin@example.org", admin),
            ),
        ),
    )

    private val opened = mutableListOf<String>()

    private fun change(id: String, block: (AccountSection) -> AccountSection) {
        state = state.copy(sections = state.sections.map { if (it.chip.id == id) block(it) else it })
    }

    private val actions = object : MailboxesActions {
        override fun toggleAccount(accountId: String) {
            state = state.copy(sections = state.sections.map { it.copy(open = it.chip.id == accountId && !it.open) })
        }

        override fun toggleFolder(accountId: String, path: String) =
            change(accountId) { it.copy(openFolders = toggleFolder(it.tree, it.openFolders, path)) }

        override fun showFolder(accountId: String, path: String) {
            opened += "$accountId:$path"
        }
    }

    private fun show(dark: Boolean = false, fontScale: Float? = null) = compose.setContent {
        val density = LocalDensity.current
        CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale ?: density.fontScale)) {
            PlimailTheme(dark = dark) { MailboxesScreen(state, actions) }
        }
    }

    private fun shot(name: String) = compose.onRoot().captureRoboImage("build/outputs/roborazzi/mail_tree_$name.png")

    private fun stateIs(text: String) = SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, text)

    private fun openDeep() {
        compose.onNodeWithText("admin@example.org").performClick()
        compose.onNodeWithContentDescription("Ouvrir Clients").performClick()
        compose.onNodeWithContentDescription("Ouvrir Atelier Durand").performClick()
        compose.onNodeWithContentDescription("Ouvrir Factures").performClick()
    }

    @Test
    @Config(qualifiers = "fr-rFR-w390dp-h1200dp-xxhdpi")
    fun `closed, then a mailbox, then down to the fourth level`() {
        show()
        compose.onNodeWithText("admin@example.org").assert(stateIs("Fermé"))
        compose.onNodeWithText("Clients").assertDoesNotExist()
        shot("closed_light")
        compose.onNodeWithText("admin@example.org").performClick()
        compose.onNodeWithText("admin@example.org").assert(stateIs("Ouvert"))
        compose.onNodeWithText("Clients").assert(stateIs("Niveau 1, Fermé"))
        compose.onNodeWithText("Atelier Durand").assertDoesNotExist()
        compose.onNodeWithContentDescription("Ouvrir Clients").performClick()
        compose.onNodeWithContentDescription("Ouvrir Atelier Durand").performClick()
        compose.onNodeWithContentDescription("Ouvrir Factures").performClick()
        compose.onNodeWithText("2026").assert(stateIs("Niveau 4"))
        state = state.copy(current = Mailbox.Folder("c", "Clients/Atelier Durand"))
        compose.waitForIdle()
        shot("open_light")
    }

    @Test
    fun `a name opens the mail, the chevron only the folder, a parent without mail both ways`() {
        state = state.copy(
            sections = listOf(
                section("a", 0xFF2B4A7F, "alex@example.org", listOf(f("Listes", selectable = false), f("Listes/Kernel"), f("Clients"), f("Clients/Rey"))),
            ),
        )
        show()
        compose.onNodeWithText("alex@example.org").performClick()
        compose.onNodeWithContentDescription("Ouvrir Clients").performClick()
        assertTrue(opened.isEmpty())
        compose.onNodeWithText("Clients").performClick()
        compose.onNodeWithText("Listes").performClick()
        compose.onNodeWithText("Kernel").performClick()
        assertEquals(listOf("a:Clients", "a:Listes/Kernel"), opened)
        // Opening « Listes » closed its sibling.
        compose.onNodeWithText("Rey").assertDoesNotExist()
    }

    @Test
    fun `a closed folder counts its subtree, an open one its own`() {
        show()
        compose.onNodeWithText("admin@example.org").performClick()
        compose.onNodeWithText("Clients").assert(hasTexts("Clients", "1"))
        compose.onNodeWithContentDescription("Ouvrir Clients").performClick()
        compose.onNodeWithText("Clients").assert(hasTexts("Clients"))
        compose.onNodeWithText("Atelier Durand").assert(hasTexts("Atelier Durand", "1"))
    }

    private fun hasTexts(vararg texts: String) = SemanticsMatcher("texts ${texts.toList()}") { node ->
        node.config.getOrElse(SemanticsProperties.Text) { emptyList() }.map { it.text } == texts.toList()
    }

    @Test
    fun `the long press menu is still there`() {
        show()
        compose.onNodeWithText("admin@example.org").performClick()
        compose.onNodeWithText("Clients").performTouchInput { longClick() }
        compose.onNodeWithText("Nouveau sous-dossier").assertExists()
        compose.onNodeWithText("Déplacer vers…").assertExists()
    }

    @Test
    @Config(qualifiers = "fr-rFR-w390dp-h1200dp-xxhdpi")
    fun dark() {
        show(dark = true)
        openDeep()
        shot("open_dark")
    }

    @Test
    @Config(qualifiers = "fr-rFR-w390dp-h1200dp-xxhdpi")
    fun largeFont() {
        show(fontScale = 2f)
        openDeep()
        shot("open_large")
    }

    @Test
    fun `the indentation shrinks when the name would have no room`() {
        assertEquals(24.dp, indentStep(3, 390.dp, 1f))
        assertTrue(indentStep(8, 390.dp, 1f) < 24.dp)
        assertEquals(4.dp, indentStep(6, 320.dp, 2f))
    }

    @Test
    fun `the move picker is the same tree`() {
        val picked = mutableListOf<String>()
        compose.setContent {
            PlimailTheme {
                FolderPickerTree(
                    listOf(PickFolder("INBOX", "/", "Boîte de réception", true), PickFolder("Clients/Rey", "/", "Rey", false)),
                ) { picked += it.path }
            }
        }
        compose.onNodeWithText("Rey").assertDoesNotExist()
        // « Clients » is not offered (it is not in the list): its name only opens it.
        compose.onNodeWithText("Clients").performClick()
        compose.onNodeWithText("Rey").performClick()
        assertEquals(listOf("Clients/Rey"), picked)
        compose.onNodeWithContentDescription("Fermer Clients").assertExists()
        shot("picker")
    }
}
