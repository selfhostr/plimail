package io.selfhostr.plimail.feature.contacts

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.network.CreateKeys
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.Removed
import io.selfhostr.plimail.core.network.UnfinishedMoves
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

data class ContactEditUiState(
    val isNew: Boolean = true,
    val draft: ContactDraft = ContactDraft(),
    /** Where a new contact goes: the server's contacts or a writable address book. */
    val target: ContactSource = ContactSource.Local,
    val books: List<AddressBookInfo> = emptyList(),
    val loading: Boolean = false,
    val saving: Boolean = false,
    val error: ContactError? = null,
    /** The contact was deleted from where it was, and is not known to be where it is wanted ([error] says why). */
    val removed: Removed? = null,
    /** Set once saved: the screen closes. */
    val saved: ContactCard? = null,
) {
    /** The check of the bar: what [ContactEditViewModel.save] would accept, and nothing loading or saving. */
    val canSave: Boolean get() = !loading && !saving && draft.isSaveable(target)
}

/** A name, an organization, an address or a number; for the server's contacts, a name or an address. */
internal fun ContactDraft.isSaveable(target: ContactSource): Boolean {
    if (fullName.isEmpty() && organization.isBlank() && cleanEmails.isEmpty() && cleanPhones.isEmpty()) return false
    return !(target == ContactSource.Local && fullName.isEmpty() && cleanEmails.isEmpty())
}

@HiltViewModel
class ContactEditViewModel @Inject constructor(
    handle: SavedStateHandle,
    private val repository: ContactsRepository,
    createKeys: CreateKeys = CreateKeys { false },
    createTimes: CreateTimes = CreateTimes(),
    moves: UnfinishedMoves = UnfinishedMoves(),
    private val notices: ContactNotices = ContactNotices(),
) : ViewModel() {
    // The fields of [ContactEditDestination], read by name (see ContactDetailViewModel).
    private val id: String? = handle["id"]
    private var original: ContactCard? = null

    private val creation = ContactCreation(repository, createKeys, createTimes, moves)

    private val _state = MutableStateFlow(
        ContactEditUiState(isNew = id == null, target = ContactSource.of(handle.get<String>("source") ?: ContactSource.LOCAL_KEY)),
    )
    val state: StateFlow<ContactEditUiState> = _state.asStateFlow()

    init {
        if (id == null) {
            loadBooks()
            viewModelScope.launch { creation.prepare() }
        } else {
            loadContact(id)
        }
    }

    private fun loadBooks() {
        viewModelScope.launch {
            try {
                val writable = repository.addressBooks().filter { !it.readOnly }
                _state.update { it.copy(books = writable) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The server's contacts stay available as a target.
            }
        }
    }

    private fun loadContact(id: String) {
        _state.update { it.copy(loading = true) }
        viewModelScope.launch {
            try {
                val card = repository.get(_state.value.target, id)
                original = card
                _state.update { it.copy(draft = ContactDraft.from(card), loading = false) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(loading = false, error = e.toContactError(ContactError.Load)) }
            }
        }
    }

    fun edit(change: (ContactDraft) -> ContactDraft) = _state.update { it.copy(draft = change(it.draft), error = null) }

    fun onTarget(target: ContactSource) = _state.update { it.copy(target = target) }

    fun addEmail() = edit { it.copy(emails = it.emails + "") }
    fun addPhone() = edit { it.copy(phones = it.phones + "") }
    fun removeEmail(index: Int) = edit { d -> d.copy(emails = d.emails.filterIndexed { i, _ -> i != index }.ifEmpty { listOf("") }) }
    fun removePhone(index: Int) = edit { d -> d.copy(phones = d.phones.filterIndexed { i, _ -> i != index }.ifEmpty { listOf("") }) }

    fun save() {
        val s = _state.value
        if (s.saving || s.loading) return
        val d = s.draft
        // Both routes refuse a contact with nothing to show (see isSaveable).
        if (!d.isSaveable(s.target)) {
            _state.update { it.copy(error = ContactError.Required) }
            return
        }
        _state.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            try {
                val prior = original
                val card = if (prior == null) creation.save(s.target, d) { left(it, d) } else repository.update(prior, d)
                _state.update { it.copy(saving = false, saved = card) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(saving = false, error = e.toContactError(ContactError.Save), removed = creation.removed) }
            }
        }
    }

    /** The end of a save that went on after its form was left: a failure is said over the list, which reads its contacts again. */
    private fun left(failure: Exception?, draft: ContactDraft) {
        if (failure != null) {
            val kind = when (creation.removed) {
                Removed.NotMade -> ContactNotice.Kind.Removed
                Removed.Unsure -> ContactNotice.Kind.RemovedUnsure
                null -> ContactNotice.Kind.SaveUnsure
            }
            val name = listOf(draft.fullName, draft.organization) + draft.cleanEmails + draft.cleanPhones
            notices.say(ContactNotice(kind, name.first { it.isNotBlank() }.trim()))
        }
        repository.changed()
    }

    /** Left without an answer: a contact that may have arrived shows in the list, rather than being typed again. */
    override fun onCleared() {
        if (_state.value.saved == null && creation.mayBeThere) repository.changed()
    }
}
