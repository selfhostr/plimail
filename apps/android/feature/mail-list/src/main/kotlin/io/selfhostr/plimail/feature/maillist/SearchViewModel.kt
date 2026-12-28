package io.selfhostr.plimail.feature.maillist

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import dagger.hilt.android.lifecycle.HiltViewModel
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.isEncryptedSnippet
import io.selfhostr.plimail.core.network.meansNoServer
import io.selfhostr.plimail.feature.maillist.data.FaviconCache
import io.selfhostr.plimail.feature.maillist.data.FaviconSource
import io.selfhostr.plimail.feature.maillist.data.FolderKind
import io.selfhostr.plimail.feature.maillist.data.MailRepository
import io.selfhostr.plimail.feature.maillist.data.MailRow
import io.selfhostr.plimail.feature.maillist.data.Mailbox
import io.selfhostr.plimail.feature.maillist.data.SearchRepository
import io.selfhostr.plimail.feature.maillist.data.kind
import io.selfhostr.plimail.feature.maillist.data.ownAddresses
import io.selfhostr.plimail.feature.maillist.offline.epochMs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The chips of the search (iOS `InboxView.SearchFilter`): they narrow the answers on screen. */
sealed interface SearchFilter {
    data object All : SearchFilter
    data object Unread : SearchFilter
    data object Attachments : SearchFilter
    data class Account(val id: String) : SearchFilter
}

/** What the search says on its own, at the bottom. */
enum class SearchNotice { TooMany, ServerFailed }

data class SearchUiState(
    val query: String = "",
    /** The answers, already narrowed by [filter]; empty until two letters are typed. */
    val results: List<MessageItem> = emptyList(),
    val filter: SearchFilter = SearchFilter.All,
    val accounts: List<AccountChip> = emptyList(),
    /** The words searched for, newest first, kept on this phone (four are shown). */
    val recents: List<String> = emptyList(),
    val notice: SearchNotice? = null,
    /** The server cannot be reached (or is slow to answer): these are found in the mail kept on the phone only. */
    val fromPhone: Boolean = false,
    /** « Dans : … »: where the server searches, and the choices offered for the list shown. */
    val within: SearchIn = SearchIn.All,
    val withinOptions: List<SearchIn> = listOf(SearchIn.All),
) {
    /** Two letters at least: the results show. */
    val typed: Boolean get() = query.trim().length >= MIN_QUERY
}

/** The searches kept on the phone (iOS `recentSearches` in the user defaults). */
interface RecentSearches {
    fun load(): List<String>
    fun save(list: List<String>)
}

class PrefsRecentSearches(context: Context) : RecentSearches {
    private val prefs = context.getSharedPreferences("mail_search", Context.MODE_PRIVATE)

    override fun load(): List<String> = prefs.getString(KEY, null)?.split('\n')?.filter { it.isNotEmpty() }.orEmpty()

    override fun save(list: List<String>) {
        prefs.edit().putString(KEY, list.joinToString("\n")).apply()
    }

    private companion object {
        const val KEY = "recentSearches"
    }
}

/** [text] on top of [recents], once whatever its case, eight at most. */
fun remembered(recents: List<String>, text: String): List<String> =
    (listOf(text) + recents.filterNot { it.equals(text, ignoreCase = true) }).take(MAX_RECENTS)

/** The loaded rows that hold every word of [query] (sender, address, subject, preview): shown while the server searches. */
fun localMatches(rows: List<MailRow>, query: String): List<MailRow> {
    val words = query.split(' ').filter { it.isNotBlank() }
    if (words.isEmpty()) return rows
    return rows.filter { row ->
        val text = listOf(row.sender, row.fromEmail.orEmpty(), row.subject.orEmpty(), row.snippet.takeUnless { it.isEncryptedSnippet() }.orEmpty()).joinToString(" ")
        words.all { text.contains(it, ignoreCase = true) }
    }
}

/**
 * « Dans : » of the search (asked by Noé, not in iOS 0.1.16): the folder shown, every folder of the account shown,
 * or every account. [All] by default.
 */
enum class SearchIn { Folder, Account, All }

/**
 * The choices that make sense for the list shown: no « ce dossier » in the unified list or a label's, and no « toute
 * la boîte » there either unless the user has one account (which is then the one meant).
 */
fun searchOptions(mailbox: Mailbox, accounts: List<String>): List<SearchIn> = when (mailbox) {
    is Mailbox.Folder -> listOf(SearchIn.Folder, SearchIn.Account, SearchIn.All)
    Mailbox.Unified, Mailbox.Promotions, is Mailbox.Label -> if (accounts.size == 1) listOf(SearchIn.Account, SearchIn.All) else listOf(SearchIn.All)
}

/** The account and folder the server searches (`search.messages`); a choice that does not apply searches everything. */
fun searchScope(mailbox: Mailbox, within: SearchIn, accounts: List<String>): Pair<String?, String?> {
    if (within !in searchOptions(mailbox, accounts)) return null to null
    val folder = mailbox as? Mailbox.Folder
    return when (within) {
        SearchIn.All -> null to null
        SearchIn.Account -> (folder?.accountId ?: accounts.single()) to null
        SearchIn.Folder -> folder!!.accountId to folder.path
    }
}

internal fun SearchFilter.matches(row: MessageItem): Boolean = when (this) {
    SearchFilter.All -> true
    SearchFilter.Unread -> row.unread
    SearchFilter.Attachments -> row.attachments
    is SearchFilter.Account -> row.accountId == id
}

/**
 * The search of the mail list (iOS `InboxView.searchScreen`): what the list shows (every account, one account or one
 * folder) is searched on the server once typing pauses; the loaded list and the mail kept on the phone answer meanwhile,
 * and alone when the server cannot.
 */
@HiltViewModel
class SearchViewModel @Inject constructor(
    private val search: SearchRepository,
    private val mail: MailRepository,
    private val clock: MailClock,
    private val recentStore: RecentSearches,
    favicons: FaviconCache? = null,
) : ViewModel() {
    val favicons: FaviconSource? = favicons
    private val query = MutableStateFlow("")
    private val filter = MutableStateFlow<SearchFilter>(SearchFilter.All)
    private val within = MutableStateFlow(SearchIn.All)
    private val results = MutableStateFlow<List<MailRow>?>(null)
    private val fromPhone = MutableStateFlow(false)
    private val notice = MutableStateFlow<SearchNotice?>(null)
    private val recents = MutableStateFlow(recentStore.load())
    private var job: Job? = null
    private var noticeJob: Job? = null

    val state: StateFlow<SearchUiState> = combine(
        combine(query, filter, results, within) { q, f, r, w -> Asked(q, f, r, w) },
        mail.accounts,
        mail.folders,
        recents,
        combine(notice, fromPhone, ::Pair),
    ) { (q, f, found, w), accounts, folders, recent, (n, phone) ->
        val now = clock.now()
        val own = ownAddresses(accounts)
        val current = mail.current.value
        val kind = (current as? Mailbox.Folder)?.let { c -> folders[c.accountId]?.find { it.path == c.path }?.kind() }
        val sentBox = kind == FolderKind.Sent || kind == FolderKind.Drafts
        SearchUiState(
            query = q,
            results = found.orEmpty().map { it.toItem(now, unified = true, own = own, sentBox = sentBox) }.filter { f.matches(it) },
            filter = f,
            accounts = accounts.orEmpty().map { it.toChip() },
            recents = recent,
            notice = n,
            fromPhone = phone,
            within = w,
            withinOptions = searchOptions(current, accounts.orEmpty().map { it.id }),
        )
    }.stateIn(viewModelScope, SharingStarted.Eagerly, SearchUiState(recents = recents.value))

    init {
        // A result opened then archived, starred or found to be gone: its row follows, the search is not made again.
        viewModelScope.launch { mail.rowChanges.collect { change -> results.update { it?.let(change) } } }
    }

    /** The text changed: the loaded list answers at once, the server once typing pauses. */
    fun onQuery(text: String) {
        job?.cancel()
        query.value = text
        val trimmed = text.trim()
        if (trimmed.length < MIN_QUERY) {
            results.value = null
            fromPhone.value = false
            return
        }
        val mailbox = mail.current.value
        val loaded = localMatches(mail.pages.value[mailbox]?.rows.orEmpty(), trimmed)
        results.value = loaded
        job = viewModelScope.launch {
            delay(DEBOUNCE_MS)
            val (accountId, folder) = searchScope(mailbox, within.value, mail.accounts.value.orEmpty().map { it.id })
            val kept = launch {
                val found = mail.searchKept(trimmed, accountId, folder)
                val known = found.mapTo(HashSet()) { it.id }
                results.value = (found + loaded.filter { it.id !in known }).sortedByDescending { epochMs(it.date) }
            }
            // A server that does not answer is said as such before its time-out.
            val slow = launch {
                delay(SLOW_MS)
                fromPhone.value = true
            }
            try {
                val found = search.messages(trimmed, accountId, folder)
                kept.cancelAndJoin()
                slow.cancelAndJoin()
                results.value = found
                fromPhone.value = false
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                slow.cancelAndJoin()
                fromPhone.value = e.meansNoServer()
                when {
                    e is ApiException && e.status == 429 -> show(SearchNotice.TooMany)
                    !e.meansNoServer() -> show(SearchNotice.ServerFailed)
                }
            }
        }
    }

    /** « Dans : … » changed: the words are searched again there. */
    fun setWithin(next: SearchIn) {
        if (within.value == next) return
        within.value = next
        onQuery(query.value)
    }

    fun setFilter(next: SearchFilter) {
        filter.value = next
    }

    fun useRecent(text: String) = onQuery(text)

    /** The keyboard's search key, and opening a result: the words are kept among the recent searches. */
    fun remember() {
        val text = query.value.trim()
        if (text.length < MIN_QUERY) return
        recents.value = remembered(recents.value, text)
        recentStore.save(recents.value)
    }

    private fun show(n: SearchNotice) {
        noticeJob?.cancel()
        notice.value = n
        noticeJob = viewModelScope.launch {
            delay(NOTICE_MS)
            notice.value = null
        }
    }

    private companion object {
        const val DEBOUNCE_MS = 350L
        const val SLOW_MS = 3_000L
        const val NOTICE_MS = 4_000L
    }
}

private data class Asked(val query: String, val filter: SearchFilter, val results: List<MailRow>?, val within: SearchIn)

private const val MIN_QUERY = 2
private const val MAX_RECENTS = 8
