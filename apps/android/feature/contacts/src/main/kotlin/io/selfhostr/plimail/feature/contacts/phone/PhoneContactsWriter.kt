package io.selfhostr.plimail.feature.contacts.phone

import android.accounts.Account
import android.content.ContentProviderOperation
import android.content.ContentResolver
import android.content.ContentUris
import android.content.ContentValues
import android.content.OperationApplicationException
import android.net.Uri
import android.os.RemoteException
import android.provider.ContactsContract
import android.provider.ContactsContract.Data
import android.provider.ContactsContract.RawContacts

/** One contact to write. [rawId]: its row in the phone, when it is there already. */
internal class ToWrite(val key: String, val contact: PhoneContact, val rawId: Long?)

/**
 * Writes Plimail's own contacts in the phone, and nothing else. Every update and delete goes through [own], which limits it to
 * the account of [account] in the provider itself, and a value is only added to a row made or checked in the same transaction.
 * It reads nothing: the app has no permission to (`READ_CONTACTS` is not asked), so what is there is remembered in
 * [PhoneContactsFile].
 */
internal class PhoneContactsWriter(private val resolver: ContentResolver, private val account: Account) {
    /** The table, limited to our account; as a sync adapter: a delete is a real one, and read-only rows are ours to change. */
    private fun own(table: Uri): Uri = table.buildUpon()
        .appendQueryParameter(RawContacts.ACCOUNT_NAME, account.name)
        .appendQueryParameter(RawContacts.ACCOUNT_TYPE, account.type)
        .appendQueryParameter(ContactsContract.CALLER_IS_SYNCADAPTER, "true")
        .build()

    private val rawContacts = own(RawContacts.CONTENT_URI)
    private val data = own(Data.CONTENT_URI)

    /** Without this, contacts that are in no group stay hidden in some Contacts apps. */
    fun show() {
        val values = ContentValues().apply {
            put(ContactsContract.Settings.ACCOUNT_NAME, account.name)
            put(ContactsContract.Settings.ACCOUNT_TYPE, account.type)
            put(ContactsContract.Settings.UNGROUPED_VISIBLE, 1)
        }
        resolver.insert(own(ContactsContract.Settings.CONTENT_URI), values)
    }

    /** Whether the row is still there and ours: false after the phone's contacts were erased as a whole. */
    fun has(key: String, rawId: Long): Boolean =
        resolver.update(rawContacts, ContentValues().apply { put(RawContacts.SOURCE_ID, key) }, "${RawContacts._ID}=? AND ${RawContacts.SOURCE_ID}=?", arrayOf(rawId.toString(), key)) == 1

    fun delete(keys: Collection<String>) = keys.chunked(DELETES).forEach { some ->
        resolver.delete(rawContacts, "${RawContacts.SOURCE_ID} IN (${some.joinToString(",") { "?" }})", some.toTypedArray())
    }

    fun deleteAll() {
        resolver.delete(rawContacts, null, null)
    }

    /**
     * Writes [contacts], a batch of them at a time, each batch in whole or not at all, and tells [written] the row of each one.
     * When a batch is refused its contacts go one by one, made again from nothing; one that is still refused is left out.
     */
    fun write(contacts: List<ToWrite>, written: (ToWrite, Long) -> Unit) = batches(contacts).forEach { batch ->
        try {
            apply(batch, written)
        } catch (e: Exception) {
            if (e is SecurityException || e is RemoteException) throw e
            batch.forEach { one ->
                try {
                    apply(listOf(ToWrite(one.key, one.contact, rawId = null)), written)
                } catch (_: OperationApplicationException) {
                } catch (e: RuntimeException) {
                    if (e is SecurityException) throw e
                }
            }
        }
    }

    private fun batches(contacts: List<ToWrite>): List<List<ToWrite>> = buildList {
        var batch = mutableListOf<ToWrite>()
        var operations = 0
        var photos = 0
        contacts.forEach { one ->
            val rows = one.contact.rows().size + 2
            val photo = one.contact.photo?.length ?: 0
            if (batch.isNotEmpty() && (operations + rows > OPERATIONS || photos + photo > PHOTOS)) {
                add(batch)
                batch = mutableListOf()
                operations = 0
                photos = 0
            }
            batch += one
            operations += rows
            photos += photo
        }
        if (batch.isNotEmpty()) add(batch)
    }

    private fun apply(batch: List<ToWrite>, written: (ToWrite, Long) -> Unit) {
        val operations = ArrayList<ContentProviderOperation>()
        val made = HashMap<String, Int>()
        batch.forEach { one ->
            val source = arrayOf(one.key)
            if (one.rawId != null) {
                val row = arrayOf(one.rawId.toString(), one.key)
                // The row must still be this contact, or the whole batch is undone: its number may have gone to someone else's.
                operations += ContentProviderOperation.newUpdate(rawContacts).withSelection("${RawContacts._ID}=? AND ${RawContacts.SOURCE_ID}=?", row)
                    .withValue(RawContacts.SOURCE_ID, one.key).withExpectedCount(1).build()
                operations += ContentProviderOperation.newDelete(data).withSelection("${Data.RAW_CONTACT_ID}=?", arrayOf(one.rawId.toString())).build()
                one.contact.rows().forEach { operations += ContentProviderOperation.newInsert(data).withValues(it).withValue(Data.RAW_CONTACT_ID, one.rawId).build() }
            } else {
                // One that a run cut short had written already goes first: never twice.
                operations += ContentProviderOperation.newDelete(rawContacts).withSelection("${RawContacts.SOURCE_ID}=?", source).build()
                val at = operations.size
                made[one.key] = at
                operations += ContentProviderOperation.newInsert(rawContacts)
                    .withValue(RawContacts.ACCOUNT_NAME, account.name)
                    .withValue(RawContacts.ACCOUNT_TYPE, account.type)
                    .withValue(RawContacts.SOURCE_ID, one.key)
                    .withValue(RawContacts.RAW_CONTACT_IS_READ_ONLY, 1)
                    .build()
                one.contact.rows().forEach { operations += ContentProviderOperation.newInsert(data).withValues(it).withValueBackReference(Data.RAW_CONTACT_ID, at).build() }
            }
        }
        val results = resolver.applyBatch(ContactsContract.AUTHORITY, operations)
        batch.forEach { one -> written(one, one.rawId ?: ContentUris.parseId(results[made.getValue(one.key)].uri!!)) }
    }

    private companion object {
        /** The provider refuses more than 500 in one transaction. */
        const val OPERATIONS = 400

        /** In characters of base64: a call to another process carries less than 1 MB in all. */
        const val PHOTOS = 300_000
        const val DELETES = 100
    }
}
