package io.selfhostr.plimail.feature.contacts.phone

import android.Manifest
import android.accounts.Account
import android.content.ContentProvider
import android.content.ContentProviderOperation
import android.content.ContentProviderResult
import android.content.ContentUris
import android.content.ContentValues
import android.content.pm.PackageManager
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.net.Uri
import android.provider.ContactsContract
import android.provider.ContactsContract.Data
import android.provider.ContactsContract.RawContacts

/**
 * The phone's contacts as Android's ContactsProvider2 keeps them, for what Plimail does with it: the account of the URI limits an
 * update or a delete (and only that: without one, everybody's rows are touched), a batch is one transaction of 500 operations
 * at most, a write needs WRITE_CONTACTS, and a read is refused, as to an app without READ_CONTACTS.
 */
class FakeContactsProvider : ContentProvider() {
    private lateinit var db: SQLiteDatabase
    val batches = mutableListOf<Int>()
    var writes = 0

    /** Called before a batch, and once it is in the database. */
    var before: () -> Unit = {}
    var committed: () -> Unit = {}

    /** A number the phone refuses. */
    var refused: String? = null

    override fun onCreate(): Boolean {
        db = SQLiteDatabase.create(null)
        db.execSQL("CREATE TABLE raw (_id INTEGER PRIMARY KEY AUTOINCREMENT, account_name TEXT, account_type TEXT, sourceid TEXT, raw_contact_is_read_only INTEGER DEFAULT 0, starred INTEGER DEFAULT 0)")
        db.execSQL("CREATE TABLE data (_id INTEGER PRIMARY KEY AUTOINCREMENT, raw_contact_id INTEGER NOT NULL, mimetype TEXT NOT NULL, is_read_only INTEGER DEFAULT 0, ${(1..15).joinToString { "data$it" }})")
        db.execSQL("CREATE TABLE settings (account_name TEXT, account_type TEXT, ungrouped_visible INTEGER)")
        return true
    }

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor =
        throw SecurityException("READ_CONTACTS")

    override fun getType(uri: Uri): String? = null

    private fun write(uri: Uri) {
        if (context!!.checkSelfPermission(Manifest.permission.WRITE_CONTACTS) != PackageManager.PERMISSION_GRANTED) throw SecurityException("WRITE_CONTACTS")
        check(uri.getBooleanQueryParameter(ContactsContract.CALLER_IS_SYNCADAPTER, false)) { "not as a sync adapter: $uri" }
        writes++
    }

    private fun table(uri: Uri) = when (uri.path) {
        RawContacts.CONTENT_URI.path -> "raw"
        Data.CONTENT_URI.path -> "data"
        ContactsContract.Settings.CONTENT_URI.path -> "settings"
        else -> error("unknown table: $uri")
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri {
        write(uri)
        if (refused != null && values!!.valueSet().any { it.value == refused }) throw IllegalArgumentException("refused")
        return ContentUris.withAppendedId(uri.buildUpon().clearQuery().build(), db.insertOrThrow(table(uri), null, values))
    }

    /** The rows of the account of [uri]; of everybody without one. */
    private fun limited(uri: Uri, selection: String?): String {
        val name = uri.getQueryParameter(RawContacts.ACCOUNT_NAME)
        val type = uri.getQueryParameter(RawContacts.ACCOUNT_TYPE)
        val account = if (name == null || type == null) "1" else "account_name=${quote(name)} AND account_type=${quote(type)}"
        val mine = if (table(uri) == "data") "raw_contact_id IN (SELECT _id FROM raw WHERE $account)" else account
        return mine + (selection?.let { " AND ($it)" } ?: "")
    }

    private fun quote(text: String) = "'" + text.replace("'", "''") + "'"

    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int {
        write(uri)
        return db.update(table(uri), values, limited(uri, selection), selectionArgs)
    }

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int {
        write(uri)
        return db.delete(table(uri), limited(uri, selection), selectionArgs).also { orphans() }
    }

    private fun orphans() = db.execSQL("DELETE FROM data WHERE raw_contact_id NOT IN (SELECT _id FROM raw)")

    override fun applyBatch(operations: ArrayList<ContentProviderOperation>): Array<ContentProviderResult> {
        before()
        check(operations.size <= 500) { "too many operations" }
        batches += operations.size
        db.beginTransaction()
        val results = try {
            super.applyBatch(operations).also { db.setTransactionSuccessful() }
        } finally {
            db.endTransaction()
        }
        committed()
        return results
    }

    // ---- What the person and Android do. ----------------------------------------------------------------------

    fun addOwn(account: Account?, source: String?, name: String): Long {
        val id = db.insertOrThrow("raw", null, ContentValues().apply { put("account_name", account?.name); put("account_type", account?.type); put("sourceid", source) })
        db.insertOrThrow("data", null, ContentValues().apply { put("raw_contact_id", id); put("mimetype", "name"); put("data1", name) })
        return id
    }

    fun star(name: String) = db.execSQL("UPDATE raw SET starred=1 WHERE _id IN (SELECT raw_contact_id FROM data WHERE data1=${quote(name)})")

    /** « Effacer les données » of the contacts storage: the numbers of the rows start again too. */
    fun eraseAll() = listOf("raw", "data", "settings", "sqlite_sequence").forEach { db.execSQL("DELETE FROM $it") }

    /** Android erases the contacts of the accounts that are no longer in the phone. */
    fun accountsAre(accounts: List<Account>) {
        val kept = accounts.joinToString(" OR ") { "(account_name=${quote(it.name)} AND account_type=${quote(it.type)})" }.ifEmpty { "0" }
        db.execSQL("DELETE FROM raw WHERE account_type IS NOT NULL AND NOT ($kept)")
        orphans()
    }

    /** Each contact as one line: its row, then its values. [type]: of that account type only; all but those with [not]. */
    fun lines(type: String, not: Boolean = false): List<String> = db.rawQuery(
        "SELECT raw.*, (SELECT group_concat(mimetype||'='||coalesce(data1,'')||'/'||coalesce(data2,''), ' | ') FROM (SELECT * FROM data WHERE raw_contact_id=raw._id ORDER BY _id)) FROM raw " +
            "WHERE coalesce(account_type,'') ${if (not) "<>" else "="} ? ORDER BY raw._id",
        arrayOf(type),
    ).use { c -> buildList { while (c.moveToNext()) add((0 until c.columnCount).joinToString(",") { c.getString(it) ?: "-" }) } }

    fun values(mime: String, vararg columns: String): List<List<String?>> =
        db.rawQuery("SELECT ${columns.joinToString()} FROM data WHERE mimetype=? ORDER BY _id", arrayOf(mime))
            .use { c -> buildList { while (c.moveToNext()) add(columns.indices.map { c.getString(it) }) } }

    fun visible(): Int = db.rawQuery("SELECT count(*) FROM settings WHERE ungrouped_visible=1", null).use { it.moveToFirst(); it.getInt(0) }

    fun readOnly(): Boolean = db.rawQuery("SELECT min(is_read_only) FROM data WHERE raw_contact_id IN (SELECT _id FROM raw WHERE raw_contact_is_read_only=1)", null)
        .use { it.moveToFirst(); it.getInt(0) == 1 }
}
