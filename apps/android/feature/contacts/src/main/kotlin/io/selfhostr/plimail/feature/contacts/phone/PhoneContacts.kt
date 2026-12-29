package io.selfhostr.plimail.feature.contacts.phone

import android.Manifest
import android.accounts.Account
import android.accounts.AccountManager
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import androidx.core.content.ContextCompat
import dagger.hilt.android.qualifiers.ApplicationContext
import io.selfhostr.plimail.api.endpoints.AddressBooksApi
import io.selfhostr.plimail.api.endpoints.ContactsApi
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.auth.SessionRepository
import io.selfhostr.plimail.core.auth.shareOwner
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.Background
import io.selfhostr.plimail.core.network.bodyOrThrow
import io.selfhostr.plimail.feature.contacts.ContactSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.time.Clock
import javax.inject.Inject
import javax.inject.Singleton

/** « Afficher mes contacts dans le téléphone » as the settings show it. */
data class PhoneContactsChoice(val on: Boolean = false, val hidden: Set<String> = emptySet())

/**
 * Plimail's contacts shown in the phone (the Contacts app, the other apps, the name of a caller), one way only: from Plimail to
 * the phone (specs/mobile-phone-contacts-android.md). They belong to an account of the phone of Plimail's own type, which
 * keeps them apart from the person's own; Android erases them with it.
 *
 * The app keeps no copy of the contacts (its list asks the server), so a pass lists them, reads the cards that changed since the
 * last one, and writes those only.
 */
@Singleton
class PhoneContacts internal constructor(
    private val context: Context,
    private val sessions: SessionRepository,
    private val contacts: ContactsApi,
    private val books: AddressBooksApi,
    private val clock: Clock,
) {
    @Inject
    constructor(
        @ApplicationContext context: Context,
        sessions: SessionRepository,
        @Background contacts: ContactsApi,
        @Background books: AddressBooksApi,
    ) : this(context, sessions, contacts, books, Clock.systemUTC())

    private val store = PhoneContactsStore(context.noBackupFilesDir)
    private val accounts = AccountManager.get(context)

    /** The app's id: the `phone_contacts_account_type` of its manifest is made from the same. */
    private val accountType = context.packageName

    /** Held by whoever changes the phone's contacts or the file; never during a request to the server. */
    private val lock = Mutex()
    private val passes = Mutex()
    private var file: PhoneContactsFile? = null
    private var read = false

    private val _choice = MutableStateFlow(PhoneContactsChoice())
    val choice: StateFlow<PhoneContactsChoice> = _choice.asStateFlow()

    /** A pass was asked for: the one that runs looks again before it ends. */
    @Volatile
    internal var asked = false

    val allowed: Boolean
        get() = ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_CONTACTS) == PackageManager.PERMISSION_GRANTED

    /** Turns it on for the person signed in, the permission being given. False when the phone does not let the app add its account. */
    suspend fun turnOn(): Boolean = locked {
        val session = sessions.session ?: return@locked false
        if (!allowed) return@locked false
        if (current() != null) return@locked true
        erase()
        val account = Account(session.username, accountType)
        try {
            if (!accounts.addAccountExplicitly(account, null, null)) return@locked false
            writer(account.name).show()
            save(PhoneContactsFile(session.shareOwner, account.name))
            true
        } catch (e: Exception) {
            Log.w(TAG, "phone contacts: could not start (${e.javaClass.simpleName})")
            erase()
            false
        }
    }

    /** Turned off, signed out, another person: nothing of Plimail stays among the phone's contacts. */
    suspend fun turnOff() = locked { erase() }

    /** Leaves an address book out, at once, or takes it back at the next pass. */
    suspend fun hide(book: String, hidden: Boolean) = locked {
        val now = current() ?: return@locked
        save(now.copy(hidden = if (hidden) now.hidden + book else now.hidden - book))
        if (hidden) delete(now.written.keys.filter { bookOf(it) == book })
    }

    /** Turned on, and still allowed; what no longer is goes from the phone. */
    suspend fun check(): Boolean = locked { current() != null }

    /** Nothing was asked for in particular: the last pass is old enough for another. */
    suspend fun due(): Boolean = locked { current()?.let { clock.millis() - it.lastPass !in 0 until REST_MS } == true }

    /** Brings the phone's contacts to what the server has. False when something stopped it before the end: to be tried again. */
    suspend fun pass(): Boolean = passes.withLock {
        withContext(Dispatchers.IO) {
            val owner = locked { current()?.owner } ?: return@withContext true
            try {
                run(owner)
                true
            } catch (e: CancellationException) {
                throw e
            } catch (_: Stopped) {
                true
            } catch (e: Exception) {
                // A permission taken back is seen here.
                check()
                Log.w(TAG, "phone contacts: pass stopped (${if (e is ApiException) "HTTP ${e.status}" else e.javaClass.simpleName})")
                false
            }
        }
    }

    private suspend fun run(owner: String) {
        writing(owner) { rebuildIfErased() }
        val known = books.addressBooksList().bodyOrThrow().map { it.id }
        writing(owner) { now ->
            val shown = (known + ContactSource.LOCAL_KEY).toSet() - now.hidden
            delete(now.written.keys.filter { bookOf(it) !in shown })
        }
        val hidden = writing(owner) { it.hidden }
        // The CardDAV books first: of a contact that is the same in two places, theirs is kept.
        val listings = (known + ContactSource.LOCAL_KEY).filter { it !in hidden }
            .associateWith { if (it == ContactSource.LOCAL_KEY) listSaved() else listBook(it) }
        val twice = repeated(listings.values.flatMap { it.items }.map { Triple(it.key, bookOf(it.key), it.basic) })
        writing(owner) { now -> delete(now.written.keys.filter { it in twice }) }
        listings.forEach { (book, listing) -> show(owner, book, Listing(listing.items.filter { it.key !in twice }, listing.whole)) }
        writing(owner) { save(it.copy(lastPass = clock.millis())) }
    }

    /** [whole]: the list says everything, so that what is not in it is gone. */
    private class Listing(val items: List<Item>, val whole: Boolean)

    /** [basic]: what the list says. [read]: the whole contact, asked of the server; null when it is gone meanwhile. */
    private class Item(val key: String, val basic: PhoneContact, val stamp: String, val read: suspend () -> PhoneContact?)

    /** The server's own contacts, without those it collected from the mail sent: nobody chose those. */
    private suspend fun listSaved(): Listing {
        val rows = LinkedHashMap<String, Item>()
        var offset = 0
        var total: Int
        do {
            val page = contacts.contactsList(limit = PAGE, offset = offset, isAuto = "false").bodyOrThrow()
            total = page.total
            page.contacts.forEach { row ->
                val basic = row.toPhoneContact()
                val key = keyOf(ContactSource.LOCAL_KEY, row.id)
                rows[key] = Item(key, basic, stampOf(basic, row.updatedAt, row.hasContactPhoto)) {
                    if (row.hasContactPhoto) orGone { basic.copy(photo = smallPhoto(contacts.contactsGet(row.id).bodyOrThrow().photoData)) } else basic
                }
            }
            offset += page.contacts.size
        } while (page.contacts.isNotEmpty() && offset < total)
        // A contact made or deleted while the pages went by may have hidden another one.
        return Listing(rows.values.toList(), whole = rows.size == total)
    }

    private suspend fun listBook(book: String): Listing {
        val page = books.addressBooksListContacts(book).bodyOrThrow()
        return Listing(
            page.contacts.map { row ->
                val basic = row.toPhoneContact()
                Item(keyOf(book, row.id), basic, stampOf(basic, row.etag.orEmpty(), row.hasPhoto)) {
                    orGone { basic.with(books.addressBooksGetContact(row.id).bodyOrThrow()) }
                }
            },
            whole = !page.truncated,
        )
    }

    private fun stampOf(basic: PhoneContact, version: String, photo: Boolean) = sha256("$FORMAT|$version|$photo|${basic.hash()}")

    private suspend fun orGone(block: suspend () -> PhoneContact): PhoneContact? = try {
        block()
    } catch (e: ApiException) {
        if (e.status == 404) null else throw e
    }

    private suspend fun show(owner: String, book: String, listing: Listing) {
        if (listing.whole) {
            val there = listing.items.map { it.key }.toSet()
            writing(owner) { now -> delete(now.written.keys.filter { bookOf(it) == book && it !in there }) }
        }
        val changed = writing(owner) { now -> listing.items.filter { now.written[it.key]?.stamp != it.stamp } }
        changed.chunked(CHUNK).forEach { some ->
            // Two at a time, as every request nobody waits for.
            val whole = some.chunked(2).flatMap { two -> coroutineScope { two.map { async { it to it.read() } }.awaitAll() } }
            writing(owner) { now -> if (book !in now.hidden) write(whole.mapNotNull { (item, contact) -> contact?.let { item to it } }) }
        }
    }

    // ---- Under the lock. --------------------------------------------------------------------------------------

    private fun write(items: List<Pair<Item, PhoneContact>>) {
        delete(items.filter { it.second.isEmpty }.map { it.first.key }.filter { it in file?.written.orEmpty() })
        val before = file ?: return
        val next = before.written.toMutableMap()
        val hashes = items.associate { (item, contact) -> item.key to contact.hash() }
        val stamps = items.associate { (item, _) -> item.key to item.stamp }
        val (same, other) = items.filterNot { it.second.isEmpty }.partition { (item, _) -> next[item.key]?.hash == hashes[item.key] }
        // Known before they are written: a run cut short leaves none in the phone that the next one does not know.
        other.forEach { (item, _) -> if (item.key !in next) next[item.key] = PhoneContactsFile.Written() }
        if (other.isNotEmpty()) save(before.copy(written = next.toMap()))
        same.forEach { (item, _) -> next[item.key] = next.getValue(item.key).copy(stamp = item.stamp) }
        try {
            writer(before.account).write(other.map { (item, contact) -> ToWrite(item.key, contact, next.getValue(item.key).rawId) }) { one, rawId ->
                next[one.key] = PhoneContactsFile.Written(stamps[one.key], hashes[one.key], rawId)
            }
        } finally {
            save(before.copy(written = next))
        }
    }

    private fun delete(keys: List<String>) {
        val now = file ?: return
        if (keys.isEmpty()) return
        writer(now.account).delete(keys)
        save(now.copy(written = now.written - keys.toSet()))
    }

    /** The phone's contacts were erased as a whole (its storage cleared in Android's settings): all are to be written again. */
    private fun rebuildIfErased() {
        val now = file ?: return
        val (key, rawId) = now.written.entries.firstNotNullOfOrNull { (key, w) -> w.rawId?.let { key to it } } ?: return
        if (writer(now.account).has(key, rawId)) return
        writer(now.account).deleteAll()
        writer(now.account).show()
        save(now.copy(written = emptyMap()))
    }

    /** What is on now, for the person signed in; anything else that is left is erased. */
    private fun current(): PhoneContactsFile? {
        val state = sessions.state.value
        // The session is there, only unreadable for now: nothing is concluded from it.
        if (state is AuthState.Unavailable) return null
        if (!read) {
            file = store.read()
            read = true
        }
        val now = file
        val mine = accounts.getAccountsByType(accountType)
        val valid = now != null && now.owner == state.shareOwner && allowed && mine.size == 1 && mine.single().name == now.account
        // Also an account removed in Android's settings: that turns it off.
        if (!valid && (now != null || mine.isNotEmpty())) erase()
        publish()
        return file
    }

    /** The file first: whatever cuts this short, the next [current] finds an account without a file and ends it. */
    private fun erase() {
        store.delete()
        file = null
        read = true
        publish()
        accounts.getAccountsByType(accountType).forEach { account ->
            // At once when the app still may; Android erases the contacts of a removed account by itself in any case.
            try {
                if (allowed) writer(account.name).deleteAll()
            } catch (e: RuntimeException) {
                Log.w(TAG, "phone contacts: left to Android (${e.javaClass.simpleName})")
            }
            accounts.removeAccountExplicitly(account)
        }
    }

    private fun save(next: PhoneContactsFile) {
        store.write(next)
        file = next
        publish()
    }

    private fun publish() {
        _choice.value = file?.let { PhoneContactsChoice(on = true, hidden = it.hidden) } ?: PhoneContactsChoice()
    }

    private fun writer(account: String) = PhoneContactsWriter(context.contentResolver, Account(account, accountType))

    /** [block] when it is still on and for [owner]; else the pass ends: a sign-out may have come since the last request. */
    private suspend fun <T> writing(owner: String, block: (PhoneContactsFile) -> T): T = locked {
        val now = current()
        if (now == null || now.owner != owner) throw Stopped()
        block(now)
    }

    private suspend fun <T> locked(block: () -> T): T = withContext(Dispatchers.IO) { lock.withLock { block() } }

    private class Stopped : Exception()

    private companion object {
        const val TAG = "PhoneContacts"

        /** Raised when a contact is written in another way: all are written again. */
        const val FORMAT = 1
        const val PAGE = 500
        const val CHUNK = 100

        /** Coming back to the app, a background pass: not more often than this. */
        const val REST_MS = 15 * 60 * 1000L

        fun keyOf(book: String, id: String) = "$book:$id"

        fun bookOf(key: String) = key.substringBefore(':')
    }
}
