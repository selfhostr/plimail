package io.selfhostr.plimail.feature.settings

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import dagger.hilt.android.qualifiers.ApplicationContext
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.feature.contacts.AddressBookInfo
import io.selfhostr.plimail.feature.contacts.ContactSource
import io.selfhostr.plimail.feature.contacts.ContactsRepository
import io.selfhostr.plimail.feature.contacts.phone.PhoneContacts
import io.selfhostr.plimail.feature.contacts.phone.PhoneContactsWork
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

enum class PhoneContactsProblem { Refused, Failed }

data class PhoneContactsUiState(
    val on: Boolean = false,
    val busy: Boolean = false,
    val problem: PhoneContactsProblem? = null,
    /** The CardDAV address books; with one at least, there is a choice to make. */
    val books: List<AddressBookInfo> = emptyList(),
    val hidden: Set<String> = emptySet(),
)

/** « Afficher mes contacts dans le téléphone » and the address books it shows ([PhoneContacts]). */
@HiltViewModel
class PhoneContactsViewModel internal constructor(
    private val phone: PhoneContacts,
    private val contacts: ContactsRepository,
    private val follow: () -> Unit,
) : ViewModel() {
    @Inject
    constructor(phone: PhoneContacts, contacts: ContactsRepository, @ApplicationContext context: Context) :
        this(phone, contacts, { PhoneContactsWork.now(context) })

    private val _state = MutableStateFlow(PhoneContactsUiState())
    val state: StateFlow<PhoneContactsUiState> = _state.asStateFlow()

    val allowed: Boolean get() = phone.allowed

    init {
        viewModelScope.launch { phone.choice.collect { c -> _state.update { it.copy(on = c.on, hidden = c.hidden) } } }
    }

    /** Each time a screen shows: the permission may have been given or taken back in Android's settings. */
    fun refresh() {
        if (phone.allowed) _state.update { if (it.problem == PhoneContactsProblem.Refused) it.copy(problem = null) else it }
        viewModelScope.launch { if (phone.check()) readBooks() }
    }

    /** The caller has the permission. */
    fun set(on: Boolean) {
        if (_state.value.busy) return
        _state.update { it.copy(busy = true, problem = null) }
        viewModelScope.launch {
            val done = if (on) phone.turnOn() else true.also { phone.turnOff() }
            _state.update { it.copy(busy = false, problem = if (done) null else PhoneContactsProblem.Failed) }
            if (on && done) {
                follow()
                readBooks()
            }
        }
    }

    fun refused() = _state.update { it.copy(problem = PhoneContactsProblem.Refused) }

    fun show(book: String, shown: Boolean) {
        viewModelScope.launch {
            phone.hide(book, !shown)
            if (shown) follow()
        }
    }

    private suspend fun readBooks() {
        // Without an answer the choice of the books waits: all of them show meanwhile.
        attempt(SettingsError.Load) { contacts.addressBooks() }.onSuccess { books -> _state.update { it.copy(books = books) } }
    }
}

/** The switch: turning it on asks for the permission first. */
@Composable
internal fun rememberPhoneContactsSwitch(viewModel: PhoneContactsViewModel): (Boolean) -> Unit {
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) viewModel.set(true) else viewModel.refused()
    }
    return { on -> if (on && !viewModel.allowed) permission.launch(Manifest.permission.WRITE_CONTACTS) else viewModel.set(on) }
}

internal fun openAppSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
    runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

@Composable
internal fun PhoneContactsRows(state: PhoneContactsUiState, actions: SettingsActions) {
    SettingsSwitchRow(
        Symbols.Person,
        stringResource(R.string.settings_phone_contacts),
        checked = state.on,
        modifier = Modifier.testTag("phoneContactsRow"),
        onChange = actions::phoneContacts,
    )
    when {
        state.problem == PhoneContactsProblem.Refused -> SettingsRow(
            stringResource(R.string.settings_phone_contacts_refused),
            chevron = true,
            onClick = actions::openPhoneSettings,
        )
        state.problem == PhoneContactsProblem.Failed -> SettingsRow(stringResource(R.string.settings_phone_contacts_failed))
        state.on && state.books.isNotEmpty() -> SettingsLinkRow(
            Symbols.Group,
            stringResource(R.string.settings_phone_books),
            Modifier.testTag("phoneBooksRow"),
        ) { actions.open(SettingsEntry.PhoneBooks) }
    }
}

@Composable
fun PhoneBooksRoute(onBack: () -> Unit, viewModel: PhoneContactsViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    LifecycleResumeEffect(viewModel) {
        viewModel.refresh()
        onPauseOrDispose {}
    }
    PhoneBooksScreen(state, onBack, viewModel::show)
}

/** « Carnets affichés »: one switch per address book, all on by default. */
@Composable
fun PhoneBooksScreen(state: PhoneContactsUiState, onBack: () -> Unit, onShow: (String, Boolean) -> Unit) {
    SettingsSubScreen(stringResource(R.string.settings_phone_books), onBack = onBack) {
        SettingsGroup {
            SwitchRow(
                stringResource(R.string.settings_phone_books_own),
                checked = ContactSource.LOCAL_KEY !in state.hidden,
                onChange = { onShow(ContactSource.LOCAL_KEY, it) },
            )
            state.books.forEach { book ->
                GroupDivider()
                SwitchRow(book.name, checked = book.id !in state.hidden, onChange = { onShow(book.id, it) }, supporting = book.accountName)
            }
        }
    }
}
