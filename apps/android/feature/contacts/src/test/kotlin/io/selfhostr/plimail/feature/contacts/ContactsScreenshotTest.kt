package io.selfhostr.plimail.feature.contacts

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** JVM screenshots of the contacts screens, light and dark (see LoginScreenshotTest). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "fr-rFR-w390dp-h844dp-xxhdpi")
class ContactsScreenshotTest {
    @get:Rule
    val compose = createComposeRule()

    private fun shot(name: String, content: @Composable () -> Unit) {
        var dark by mutableStateOf(false)
        compose.setContent { PlimailTheme(dark = dark) { content() } }
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/contacts_${name}_light.png")
        dark = true
        compose.waitForIdle()
        compose.onRoot().captureRoboImage("build/outputs/roborazzi/contacts_${name}_dark.png")
    }

    private val books = listOf(AddressBookInfo("b1", "Famille", "dav.exemple.ch", readOnly = false, count = 12))

    private val people = listOf(
        ContactSummary("1", ContactSource.Local, "Camille Rochat", "camille.rochat@exemple.ch"),
        ContactSummary("2", ContactSource.Local, "Claire Dubois", "claire@exemple.ch"),
        ContactSummary("3", ContactSource.Local, "Léa Martin", "lea.martin@exemple.ch"),
        ContactSummary("4", ContactSource.Local, "Louis Favre", "louis@exemple.ch"),
        ContactSummary("5", ContactSource.Local, "Mathieu", "mathieu@exemple.ch", collected = true),
    )

    @Test
    fun list() = shot("list") {
        ContactsListScreen(
            ContactsListUiState(books = books, groups = groupByLetter(people), total = 236, loading = false),
            object : ContactsListActions {},
        )
    }

    private val many = listOf(
        "Alice Bonvin", "Antoine Zufferey", "Bastien Rey", "Camille Rochat", "Claire Dubois", "David Crettaz",
        "Élodie Theytaz", "Fabien Salamin", "Gaëlle Epiney", "Hugo Pont", "Inès Viaccoz", "Julien Melly",
        "Léa Martin", "Louis Favre", "Manon Caloz", "Nicolas Savioz", "Océane Zuber", "Pierre Massy",
    ).mapIndexed { i, n -> ContactSummary("m$i", ContactSource.Local, n, n.lowercase().replace(' ', '.') + "@exemple.ch") }

    @Test
    fun listIndex() = shot("list_index") {
        ContactsListScreen(ContactsListUiState(groups = groupByLetter(many), total = 236, loading = false), object : ContactsListActions {})
    }

    @Test
    fun listSearch() = shot("list_search") {
        ContactsListScreen(
            ContactsListUiState(query = "ma", books = books, groups = groupByLetter(people.filter { "ma" in it.name.lowercase() }), total = 236, loading = false),
            object : ContactsListActions {},
        )
    }

    @Test
    fun listEmpty() = shot("list_empty") {
        ContactsListScreen(ContactsListUiState(loading = false), object : ContactsListActions {})
    }

    @Test
    fun listEmptySearch() = shot("list_no_match") {
        ContactsListScreen(ContactsListUiState(query = "zz", loading = false), object : ContactsListActions {})
    }

    @Test
    fun listError() = shot("list_error") {
        ContactsListScreen(ContactsListUiState(loading = false, error = ContactError.Network), object : ContactsListActions {})
    }

    private val card = ContactCard(
        id = "c9",
        source = ContactSource.Book("b1"),
        name = "Léa Martin",
        firstName = "Léa",
        lastName = "Martin",
        organization = "Atelier Martin",
        emails = listOf(LabeledValue("lea.martin@exemple.ch", "work"), LabeledValue("lea@exemple.ch", "home")),
        phones = listOf(LabeledValue("+41 79 123 45 67", "cell")),
        note = "Voisine, préfère les messages.",
        bookName = "Famille",
        birthday = "1985-02-03",
        addresses = listOf("Rue du Lac 1\n1003 Lausanne\nSuisse"),
    )

    @Test
    fun detail() = shot("detail") { ContactDetailScreen(ContactDetailUiState(card = card, loading = false), object : ContactDetailActions {}) }

    @Test
    fun detailCollected() = shot("detail_collected") {
        ContactDetailScreen(
            ContactDetailUiState(
                card = ContactCard("5", ContactSource.Local, "mathieu@exemple.ch", emails = listOf(LabeledValue("mathieu@exemple.ch", "other")), collected = true),
                loading = false,
            ),
            object : ContactDetailActions {},
        )
    }

    @Test
    fun deleteDialog() = shot("delete") {
        ContactDetailScreen(ContactDetailUiState(card = card, loading = false, confirmDelete = true), object : ContactDetailActions {})
    }

    @Test
    fun create() = shot("new") {
        ContactEditScreen(
            ContactEditUiState(books = books, draft = ContactDraft(firstName = "Ann", emails = listOf("ann@exemple.ch", ""))),
            object : ContactEditActions {},
        )
    }

    @Test
    fun createEmpty() = shot("new_empty") { ContactEditScreen(ContactEditUiState(), object : ContactEditActions {}) }

    @Test
    fun edit() = shot("edit") {
        ContactEditScreen(ContactEditUiState(isNew = false, target = ContactSource.Book("b1"), draft = ContactDraft.from(card)), object : ContactEditActions {})
    }

    @Test
    fun editError() = shot("edit_error") {
        ContactEditScreen(
            ContactEditUiState(isNew = false, target = ContactSource.Book("b1"), draft = ContactDraft.from(card), error = ContactError.Conflict),
            object : ContactEditActions {},
        )
    }
}
