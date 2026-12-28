package io.selfhostr.plimail.core.database

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.util.Log
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Embedded
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.RawQuery
import androidx.room.RewriteQueriesToDropUnusedColumns
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Transaction
import androidx.room.Update
import androidx.room.Upsert
import androidx.room.migration.Migration
import androidx.sqlite.db.SimpleSQLiteQuery
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SupportSQLiteQuery
import io.selfhostr.plimail.core.database.MailCache.Companion.MAX_MESSAGES
import io.selfhostr.plimail.core.database.MailCache.Companion.MAX_ROWS
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.concurrent.atomic.AtomicInteger

@Entity(tableName = "lists")
internal data class ListEntity(@PrimaryKey val listKey: String, val listAccountId: String?, val total: Int)

@Entity(
    tableName = "list_rows",
    primaryKeys = ["listKey", "id"],
    indices = [Index("id"), Index("accountId")],
)
internal data class ListRowEntity(val listKey: String, val position: Int, @Embedded val row: CachedRow)

@Entity(tableName = "kept_values")
internal data class ValueEntity(@PrimaryKey val key: String, val accountId: String?, val json: String)

/**
 * A message kept, opened ([seq] grows with each opening; 0: never) or by itself ([auto]). Its body is in [BodyPiece]s:
 * a row over 2 MB cannot be read back, and a body with its images is often larger.
 */
@Entity(tableName = "mail", primaryKeys = ["id"], indices = [Index("accountId", "folder"), Index("sentAt")])
internal data class MailEntity(
    @Embedded val row: CachedRow,
    val sentAt: Long,
    val detail: String,
    val savedAt: Long,
    val seq: Long,
    val auto: Boolean,
    val bodyBytes: Long?,
    val partsKnown: Boolean,
    val searchText: String,
    val attempts: Int,
    val retryAt: Long,
    val plainReads: Int,
)

@Entity(tableName = "mail_bodies", primaryKeys = ["id", "n"])
internal data class BodyPiece(val id: String, val n: Int, val json: String)

@Entity(tableName = "mail_attachments", primaryKeys = ["messageId", "part"])
internal data class AttachmentEntity(
    val messageId: String,
    val part: String,
    val filename: String,
    val type: String,
    val size: Long,
    val keptBytes: Long?,
    val attempts: Int,
    val retryAt: Long,
)

/** The columns a header changes; the body and the rest stay. */
internal data class MailHeader(
    @Embedded val row: CachedRow,
    val sentAt: Long,
    val detail: String,
    val auto: Boolean,
)

internal data class HeaderState(val id: String, val detail: String, val auto: Boolean, val isRead: Boolean, val isStarred: Boolean)

@Dao
internal abstract class MailCacheDao {
    @Query("SELECT * FROM lists WHERE listKey = :key")
    abstract suspend fun list(key: String): ListEntity?

    @Query("SELECT * FROM list_rows WHERE listKey = :key ORDER BY position")
    abstract suspend fun rowsOf(key: String): List<ListRowEntity>

    @Upsert
    abstract suspend fun putList(list: ListEntity)

    @Query("DELETE FROM list_rows WHERE listKey = :key")
    abstract suspend fun deleteRowsOf(key: String)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    abstract suspend fun insertRows(rows: List<ListRowEntity>)

    @Query("SELECT MAX(position) FROM list_rows WHERE listKey = :key")
    abstract suspend fun lastPosition(key: String): Int?

    @Query(
        "DELETE FROM list_rows WHERE listKey = :key AND position NOT IN " +
            "(SELECT position FROM list_rows WHERE listKey = :key ORDER BY position LIMIT :max)",
    )
    abstract suspend fun trimRows(key: String, max: Int)

    @Query("UPDATE list_rows SET isRead = :isRead, isStarred = :isStarred, unreadCount = :unreadCount WHERE id = :id")
    abstract suspend fun setFlags(id: String, isRead: Boolean, isStarred: Boolean, unreadCount: Int?)

    @Query("UPDATE mail SET isRead = :isRead, isStarred = :isStarred WHERE id = :id")
    abstract suspend fun setMailFlags(id: String, isRead: Boolean, isStarred: Boolean)

    @Query("DELETE FROM list_rows WHERE id IN (:ids)")
    abstract suspend fun deleteRows(ids: List<String>)

    @Query("DELETE FROM mail WHERE id IN (:ids)")
    abstract suspend fun deleteMail(ids: List<String>)

    @Query("DELETE FROM mail_bodies WHERE id IN (:ids)")
    abstract suspend fun deleteBodies(ids: List<String>)

    @Query("DELETE FROM mail_attachments WHERE messageId IN (:ids)")
    abstract suspend fun deleteAttachments(ids: List<String>)

    @Query("SELECT json FROM kept_values WHERE `key` = :key")
    abstract suspend fun value(key: String): String?

    @Upsert
    abstract suspend fun putValue(value: ValueEntity)

    @Query("SELECT * FROM mail WHERE id = :id")
    abstract suspend fun mail(id: String): MailEntity?

    @Query("SELECT id, detail, auto, isRead, isStarred FROM mail WHERE id IN (:ids)")
    abstract suspend fun headerStates(ids: List<String>): List<HeaderState>

    @Query("SELECT MAX(seq) FROM mail")
    abstract suspend fun lastSeq(): Long?

    @Upsert
    abstract suspend fun putMail(mail: MailEntity)

    @Insert(onConflict = OnConflictStrategy.IGNORE)
    abstract suspend fun insertMail(mail: List<MailEntity>)

    @Update(entity = MailEntity::class)
    abstract suspend fun updateHeaders(headers: List<MailHeader>)

    @Query("SELECT json FROM mail_bodies WHERE id = :id ORDER BY n")
    abstract suspend fun body(id: String): List<String>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    abstract suspend fun insertPiece(piece: BodyPiece)

    @Query(
        "UPDATE mail SET bodyBytes = :bytes, partsKnown = :partsKnown, searchText = :searchText, attempts = 0, retryAt = 0 WHERE id = :id",
    )
    abstract suspend fun setBody(id: String, bytes: Long?, partsKnown: Boolean, searchText: String)

    @Query("UPDATE mail SET bodyBytes = NULL, partsKnown = 0 WHERE id IN (:ids)")
    abstract suspend fun dropBodies(ids: List<String>)

    @Query("UPDATE mail SET attempts = :attempts, retryAt = :retryAt WHERE id = :id")
    abstract suspend fun bodyFailed(id: String, attempts: Int, retryAt: Long)

    @Query("UPDATE mail SET plainReads = plainReads + 1, retryAt = :retryAt WHERE id = :id")
    abstract suspend fun plainRead(id: String, retryAt: Long)

    @Query("SELECT id FROM mail WHERE auto = 0 ORDER BY seq DESC LIMIT -1 OFFSET :max")
    abstract suspend fun openedPast(max: Int): List<String>

    @Query("SELECT id FROM mail WHERE accountId = :accountId AND folder = :folder AND sentAt >= :from AND savedAt < :readAt")
    abstract suspend fun inFolder(accountId: String, folder: String, from: Long, readAt: Long): List<String>

    @Query("SELECT id FROM mail WHERE accountId = :accountId AND folder = :folder AND auto = 1 AND sentAt < :before")
    abstract suspend fun oldInFolder(accountId: String, folder: String, before: Long): List<String>

    @Query("SELECT id FROM mail WHERE auto = 1 AND isStarred = 0 AND sentAt < :before")
    abstract suspend fun oldWithoutStar(before: Long): List<String>

    @Query("SELECT id FROM mail WHERE id IN (:ids) AND seq = 0")
    abstract suspend fun neverOpened(ids: List<String>): List<String>

    @Query("UPDATE mail SET auto = 0 WHERE id IN (:ids)")
    abstract suspend fun setOpenedOnly(ids: List<String>)

    @Query("SELECT id, accountId, sentAt, auto, bodyBytes, partsKnown, attempts, retryAt, plainReads FROM mail ORDER BY sentAt DESC")
    abstract suspend fun messages(): List<KeptMessage>

    @Query("SELECT id FROM mail WHERE accountId NOT IN (:accounts)")
    abstract suspend fun mailOfOtherAccounts(accounts: List<String>): List<String>

    @Query("SELECT * FROM mail WHERE auto = 1 AND folder = :folder AND accountId IN (:accounts) ORDER BY sentAt DESC LIMIT :max")
    @RewriteQueriesToDropUnusedColumns
    abstract suspend fun folderRows(accounts: List<String>, folder: String, max: Int): List<CachedRow>

    @RawQuery
    abstract suspend fun search(query: SupportSQLiteQuery): List<CachedRow>

    @Query("SELECT * FROM mail_attachments")
    abstract suspend fun attachments(): List<KeptAttachment>

    @Query("SELECT * FROM mail_attachments WHERE messageId IN (:ids)")
    abstract suspend fun attachmentsOf(ids: List<String>): List<KeptAttachment>

    @Query("SELECT keptBytes FROM mail_attachments WHERE messageId = :messageId AND part = :part")
    abstract suspend fun keptBytes(messageId: String, part: String): Long?

    @Upsert
    abstract suspend fun putAttachments(attachments: List<AttachmentEntity>)

    @Query(
        "UPDATE mail_attachments SET keptBytes = :bytes, attempts = 0, retryAt = 0 WHERE messageId = :messageId AND part = :part " +
            "AND EXISTS (SELECT 1 FROM mail WHERE id = :messageId AND auto = 1)",
    )
    abstract suspend fun setKept(messageId: String, part: String, bytes: Long): Int

    @Query("UPDATE mail_attachments SET keptBytes = NULL WHERE messageId = :messageId AND part = :part")
    abstract suspend fun notKept(messageId: String, part: String)

    @Query("UPDATE mail_attachments SET attempts = :attempts, retryAt = :retryAt WHERE messageId = :messageId AND part = :part")
    abstract suspend fun attachmentFailed(messageId: String, part: String, attempts: Int, retryAt: Long)

    @Query("UPDATE mail_attachments SET size = :size WHERE messageId = :messageId AND part = :part")
    abstract suspend fun setSize(messageId: String, part: String, size: Long)

    @Query("DELETE FROM list_rows WHERE accountId NOT IN (:ids)")
    abstract suspend fun deleteRowsOfOtherAccounts(ids: List<String>): Int

    @Query("DELETE FROM list_rows WHERE listKey IN (SELECT listKey FROM lists WHERE listAccountId NOT IN (:ids))")
    abstract suspend fun deleteListRowsOfOtherAccounts(ids: List<String>)

    @Query("DELETE FROM lists WHERE listAccountId NOT IN (:ids)")
    abstract suspend fun deleteListsOfOtherAccounts(ids: List<String>): Int

    @Query("DELETE FROM kept_values WHERE accountId NOT IN (:ids)")
    abstract suspend fun deleteValuesOfOtherAccounts(ids: List<String>): Int

    @Query("SELECT id FROM mail")
    abstract suspend fun ids(): List<String>

    /** Header and body of one state of the message: read apart, a body replaced in between would come in mixed pieces. */
    @Transaction
    open suspend fun read(id: String): Pair<MailEntity, List<String>>? = mail(id)?.let { it to if (it.bodyBytes == null) emptyList() else body(id) }

    @Transaction
    open suspend fun replaceList(key: String, accountId: String?, rows: List<CachedRow>, total: Int) {
        deleteRowsOf(key)
        insertRows(rows.take(MAX_ROWS).mapIndexed { i, row -> ListRowEntity(key, i, row) })
        putList(ListEntity(key, accountId, total))
    }

    @Transaction
    open suspend fun appendList(key: String, accountId: String?, rows: List<CachedRow>, total: Int) {
        // Pages appended to a list never kept (its first page was not written) would be a list with a hole.
        if (list(key) == null) return
        val start = (lastPosition(key) ?: -1) + 1
        insertRows(rows.mapIndexed { i, row -> ListRowEntity(key, start + i, row) })
        trimRows(key, MAX_ROWS)
        putList(ListEntity(key, accountId, total))
    }

    @Transaction
    open suspend fun updateFlags(rows: List<CachedRow>) {
        rows.forEach {
            setFlags(it.id, it.isRead, it.isStarred, it.unreadCount)
            setMailFlags(it.id, it.isRead, it.isStarred)
        }
    }

    /** The messages leave the lists too; answers the attachments whose files are to be deleted. */
    @Transaction
    open suspend fun remove(ids: List<String>): List<KeptAttachment> = ids.chunked(CHUNK).flatMap {
        deleteRows(it)
        forget(it)
    }

    /** At most [CHUNK] ids. */
    private suspend fun forget(ids: List<String>): List<KeptAttachment> {
        val files = attachmentsOf(ids)
        deleteMail(ids)
        deleteBodies(ids)
        deleteAttachments(ids)
        return files
    }

    /** No longer kept by themselves: gone, but the opened ones, which stay without their attachments. */
    @Transaction
    open suspend fun release(ids: List<String>): List<KeptAttachment> = ids.chunked(CHUNK).flatMap { chunk ->
        val never = neverOpened(chunk).toSet()
        val opened = chunk.filter { it !in never }
        setOpenedOnly(opened)
        val files = attachmentsOf(opened).filter { it.keptBytes != null }
        files.forEach { notKept(it.messageId, it.part) }
        files + forget(never.toList())
    } + trimOpened()

    private suspend fun trimOpened(): List<KeptAttachment> = openedPast(MAX_MESSAGES).chunked(CHUNK).flatMap { forget(it) }

    @Transaction
    open suspend fun putMessage(row: CachedRow?, id: String, accountId: String, detail: String, sentAt: Long, now: Long): List<KeptAttachment> {
        val before = mail(id)
        val header = row ?: before?.row ?: CachedRow(id = id, accountId = accountId, folder = "")
        putMail(
            before?.copy(
                row = header, detail = detail, savedAt = now, seq = (lastSeq() ?: 0) + 1,
                sentAt = if (sentAt != 0L) sentAt else before.sentAt,
            ) ?: MailEntity(
                header, sentAt, detail, savedAt = now, seq = (lastSeq() ?: 0) + 1, auto = false,
                bodyBytes = null, partsKnown = false, searchText = header.words(""), attempts = 0, retryAt = 0, plainReads = 0,
            ),
        )
        return trimOpened()
    }

    @Transaction
    open suspend fun keepHeaders(headers: List<KeptHeader>, now: Long): Int = headers.chunked(CHUNK).sumOf { chunk ->
        val known = headerStates(chunk.map { it.row.id }).associateBy { it.id }
        val new = chunk.filter { it.row.id !in known }
        val changed = chunk.filter { h -> known[h.row.id]?.let {
                // The flags also by themselves: changed here since, then back on the server.
                it.detail != h.detail || !it.auto || it.isRead != h.row.isRead || it.isStarred != h.row.isStarred
            } == true
        }
        insertMail(
            new.map {
                MailEntity(
                    it.row, it.sentAt, it.detail, savedAt = now, seq = 0, auto = true,
                    bodyBytes = null, partsKnown = false, searchText = it.row.words(""), attempts = 0, retryAt = 0, plainReads = 0,
                )
            },
        )
        updateHeaders(changed.map { MailHeader(it.row, it.sentAt, it.detail, auto = true) })
        new.size + changed.size
    }

    /** Answers the attachments the message no longer has. */
    @Transaction
    open suspend fun putBody(id: String, body: String, text: String, parts: List<MailPart>): List<KeptAttachment> {
        val mail = mail(id) ?: return emptyList()
        deleteBodies(listOf(id))
        pieces(body, PIECE).forEachIndexed { n, json -> insertPiece(BodyPiece(id, n, json)) }
        setBody(id, body.length.toLong(), true, mail.row.words(text))
        val before = attachmentsOf(listOf(id)).associateBy { it.part }
        deleteAttachments(listOf(id))
        putAttachments(
            parts.distinctBy { it.part }.map { p ->
                val was = before[p.part]
                AttachmentEntity(
                    id, p.part, p.filename, p.type,
                    // A size learnt from the bytes themselves is not forgotten.
                    size = maxOf(p.size, was?.size ?: 0), keptBytes = was?.keptBytes, attempts = was?.attempts ?: 0, retryAt = was?.retryAt ?: 0,
                )
            },
        )
        return before.values.filter { was -> parts.none { it.part == was.part } }
    }

    @Transaction
    open suspend fun dropBody(id: String) {
        deleteBodies(listOf(id))
        dropBodies(listOf(id))
    }

    @Transaction
    open suspend fun keepAccounts(ids: List<String>): Pair<Boolean, List<KeptAttachment>> {
        val gone = mailOfOtherAccounts(ids)
        val files = gone.chunked(CHUNK).flatMap { forget(it) }
        deleteListRowsOfOtherAccounts(ids)
        val others = deleteRowsOfOtherAccounts(ids) + deleteListsOfOtherAccounts(ids) + deleteValuesOfOtherAccounts(ids)
        return (gone.isNotEmpty() || others > 0) to files
    }

    private companion object {
        /** Below SQLite's 999 bound parameters. */
        const val CHUNK = 500
    }
}

/** Characters of a body per row: under the 2 MB a row may have to be read back, whatever the letters. */
private const val PIECE = 256 * 1024

/** What the search looks through: the header, then the start of the body's text. */
private fun CachedRow.words(text: String): String =
    searchable(listOf(fromName.orEmpty(), fromEmail.orEmpty(), subject.orEmpty(), snippet.orEmpty(), text.take(MAX_TEXT)).joinToString(" "))

private const val MAX_TEXT = 20_000

/** Characters of a header the migration reads: under the 2 MB of a row, whatever the letters. */
private const val MAX_DETAIL = 500_000

@Database(
    entities = [
        ListEntity::class, ListRowEntity::class, ValueEntity::class, MailEntity::class, BodyPiece::class, AttachmentEntity::class,
    ],
    version = 3,
    // A cache: a schema with no migration below starts empty (fallbackToDestructiveMigration).
    exportSchema = false,
)
internal abstract class MailCacheDatabase : RoomDatabase() {
    abstract fun dao(): MailCacheDao
}

/** 1 to 2: the rows kept for offline reading gain `senderVerified` (null: not known, so no decoration). */
internal val MIGRATION_1_2 = object : Migration(1, 2) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE list_rows ADD COLUMN senderVerified INTEGER")
    }
}

/**
 * 2 to 3: the opened messages (`messages`, body in one column) become rows of `mail`, with the columns the lists and the
 * search need, and their bodies are cut in pieces. Everything kept stays; the attachments of the bodies are not known.
 */
internal val MIGRATION_2_3 = object : Migration(2, 3) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `mail` (`sentAt` INTEGER NOT NULL, `detail` TEXT NOT NULL, `savedAt` INTEGER NOT NULL, " +
                "`seq` INTEGER NOT NULL, `auto` INTEGER NOT NULL, `bodyBytes` INTEGER, `partsKnown` INTEGER NOT NULL, " +
                "`searchText` TEXT NOT NULL, `attempts` INTEGER NOT NULL, `retryAt` INTEGER NOT NULL, " +
                "`plainReads` INTEGER NOT NULL, `id` TEXT NOT NULL, " +
                "`accountId` TEXT NOT NULL, `folder` TEXT NOT NULL, `accountColor` TEXT NOT NULL, `subject` TEXT, `fromName` TEXT, " +
                "`fromEmail` TEXT, `date` TEXT, `snippet` TEXT, `isRead` INTEGER NOT NULL, `isStarred` INTEGER NOT NULL, " +
                "`hasAttachments` INTEGER NOT NULL, `threadId` TEXT, `messageCount` INTEGER, `unreadCount` INTEGER, " +
                "`othersStarred` INTEGER, `senderVerified` INTEGER, PRIMARY KEY(`id`))",
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_mail_accountId_folder` ON `mail` (`accountId`, `folder`)")
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_mail_sentAt` ON `mail` (`sentAt`)")
        db.execSQL("CREATE TABLE IF NOT EXISTS `mail_bodies` (`id` TEXT NOT NULL, `n` INTEGER NOT NULL, `json` TEXT NOT NULL, PRIMARY KEY(`id`, `n`))")
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `mail_attachments` (`messageId` TEXT NOT NULL, `part` TEXT NOT NULL, `filename` TEXT NOT NULL, " +
                "`type` TEXT NOT NULL, `size` INTEGER NOT NULL, `keptBytes` INTEGER, `attempts` INTEGER NOT NULL, `retryAt` INTEGER NOT NULL, " +
                "PRIMARY KEY(`messageId`, `part`))",
        )
        // A header too large to be read back in one row could not be read before either: it must not stop the others.
        // The length only: a body of more than 2 MB cannot be read in one row, but SQLite cuts it by itself below.
        db.query("SELECT id, accountId, detail, seq, length(body) FROM messages WHERE length(detail) < $MAX_DETAIL").use { c ->
            while (c.moveToNext()) {
                val row = rowOf(c.getString(0), c.getString(1), c.getString(2))
                db.insert(
                    "mail", SQLiteDatabase.CONFLICT_REPLACE,
                    ContentValues().apply {
                        put("id", row.id)
                        put("accountId", row.accountId)
                        put("folder", row.folder)
                        put("accountColor", row.accountColor)
                        put("subject", row.subject)
                        put("fromName", row.fromName)
                        put("fromEmail", row.fromEmail)
                        put("date", row.date)
                        put("snippet", row.snippet)
                        put("isRead", row.isRead)
                        put("isStarred", row.isStarred)
                        put("hasAttachments", row.hasAttachments)
                        put("senderVerified", row.senderVerified)
                        put("sentAt", row.date?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0L)
                        put("detail", c.getString(2))
                        put("savedAt", 0L)
                        put("seq", c.getLong(3))
                        put("auto", false)
                        if (!c.isNull(4)) put("bodyBytes", c.getLong(4))
                        put("partsKnown", false)
                        put("searchText", row.words(""))
                        put("attempts", 0)
                        put("retryAt", 0L)
                        put("plainReads", 0)
                    },
                )
            }
        }
        db.execSQL(
            "WITH RECURSIVE pieces(id, n, total) AS (SELECT id, 0, length(body) FROM messages WHERE length(body) > 0 AND id IN (SELECT id FROM mail) " +
                "UNION ALL SELECT id, n + 1, total FROM pieces WHERE (n + 1) * $PIECE < total) " +
                "INSERT INTO mail_bodies (id, n, json) SELECT p.id, p.n, substr(m.body, p.n * $PIECE + 1, $PIECE) FROM pieces p JOIN messages m ON m.id = p.id",
        )
        db.execSQL("DROP TABLE messages")
    }

    private fun rowOf(id: String, accountId: String, detail: String): CachedRow {
        val json = runCatching { JSONObject(detail) }.getOrNull() ?: JSONObject()
        fun text(key: String) = if (json.isNull(key)) null else json.optString(key)
        return CachedRow(
            id = id, accountId = accountId, folder = text("folder").orEmpty(), accountColor = text("account_color").orEmpty(),
            subject = text("subject"), fromName = text("from_name"), fromEmail = text("from_email"), date = text("date"),
            snippet = text("snippet"), isRead = json.optBoolean("is_read", true), isStarred = json.optBoolean("is_starred"),
            hasAttachments = json.optBoolean("has_attachments"),
            senderVerified = if (json.isNull("sender_verified")) null else json.optBoolean("sender_verified"),
        )
    }
}

class RoomMailCache internal constructor(
    private val db: MailCacheDatabase,
    private val files: KeptFiles,
    private val clock: () -> Long = System::currentTimeMillis,
    /** Deletes the database's file, when it cannot be emptied. */
    private val deleteDatabase: () -> Boolean = { false },
) : MailCache, KeptMail {
    private val dao = db.dao()

    @Volatile
    override var onGone: ((gone: (messageId: String) -> Boolean) -> Unit)? = null

    /** Guarded writes and erases, one at a time. */
    private val writing = Mutex()
    private val erases = AtomicInteger()

    override val generation: Int get() = erases.get()

    override suspend fun guarded(generation: Int, write: suspend () -> Unit): Boolean = writing.withLock {
        if (generation != erases.get()) return@withLock false
        write()
        true
    }

    override suspend fun list(key: String): CachedList? {
        val list = dao.list(key) ?: return null
        return CachedList(dao.rowsOf(key).map { it.row }, list.total)
    }

    override suspend fun replaceList(key: String, accountId: String?, rows: List<CachedRow>, total: Int) =
        dao.replaceList(key, accountId, rows, total)

    override suspend fun appendList(key: String, accountId: String?, rows: List<CachedRow>, total: Int) =
        dao.appendList(key, accountId, rows, total)

    override suspend fun updateFlags(rows: List<CachedRow>) = dao.updateFlags(rows)

    override suspend fun remove(ids: Collection<String>) {
        if (ids.isEmpty()) return
        delete(dao.remove(ids.toList()))
        // What was copied to open its attachments goes with the message.
        val gone = ids.toHashSet()
        withContext(Dispatchers.IO) {
            files.deleteCopies(ids)
            onGone?.invoke { it in gone }
        }
    }

    override suspend fun value(key: String): String? = dao.value(key)

    override suspend fun putValue(key: String, accountId: String?, json: String) = dao.putValue(ValueEntity(key, accountId, json))

    override suspend fun message(id: String): CachedMessage? {
        val (mail, pieces) = dao.read(id) ?: return null
        return CachedMessage(id, mail.row.accountId, mail.detail, pieces.takeIf { it.isNotEmpty() }?.joinToString(""))
    }

    override suspend fun putMessage(id: String, accountId: String, detail: String, row: CachedRow?, sentAt: Long) =
        delete(dao.putMessage(row, id, accountId, detail, sentAt, clock()))

    override suspend fun putBody(id: String, body: String, text: String, parts: List<MailPart>) =
        delete(dao.putBody(id, body, text, parts))

    override suspend fun folderRows(accountIds: Collection<String>, folder: String): List<CachedRow> =
        dao.folderRows(accountIds.toList(), folder, MAX_FOLDER_ROWS)

    override suspend fun search(query: String, accountId: String?, folder: String?, limit: Int): List<CachedRow> {
        val patterns = likePatterns(query)
        if (patterns.isEmpty()) return emptyList()
        val where = patterns.map { "searchText LIKE ? ESCAPE '\\'" } + listOfNotNull(accountId?.let { "accountId = ?" }, folder?.let { "folder = ?" })
        val args = patterns + listOfNotNull(accountId, folder) + limit
        return dao.search(SimpleSQLiteQuery("SELECT $ROW FROM mail WHERE ${where.joinToString(" AND ")} ORDER BY sentAt DESC LIMIT ?", args.toTypedArray()))
    }

    override suspend fun attachment(messageId: String, part: String): File? {
        val bytes = dao.keptBytes(messageId, part) ?: return null
        return files.of(messageId, part).takeIf { withContext(Dispatchers.IO) { it.length() == bytes } }
    }

    override suspend fun adoptAttachment(messageId: String, part: String, file: File) {
        val gen = generation
        withContext(Dispatchers.IO) {
            val known = dao.attachmentsOf(listOf(messageId)).firstOrNull { it.part == part } ?: return@withContext
            if (known.keptBytes != null || file.length() > MAX_ADOPTED || dao.mail(messageId)?.auto != true) return@withContext
            guarded(gen) {
                val copy = files.adopted(messageId, part)
                try {
                    file.copyTo(copy, overwrite = true)
                    if (keep(messageId, part, copy)) files.partial(messageId, part).delete()
                } finally {
                    copy.delete()
                }
            }
        }
    }

    override suspend fun keepAccounts(accountIds: Set<String>) {
        val (gone, attachments) = dao.keepAccounts(accountIds.toList())
        if (!gone) return
        // What is being downloaded for the account that left is not written.
        erases.incrementAndGet()
        delete(attachments)
        // Also of its messages the phone no longer knew: a copy says nothing of its account.
        val known = dao.ids().toHashSet()
        withContext(Dispatchers.IO) {
            files.keepCopies(known)
            onGone?.invoke { it !in known }
        }
    }

    // ---- What is kept by itself ----------------------------------------------------------------------------

    override suspend fun keepHeaders(headers: List<KeptHeader>): Int = dao.keepHeaders(headers, clock())

    override suspend fun leftFolder(accountId: String, folder: String, seen: Set<String>, from: Long, readAt: Long) =
        remove(dao.inFolder(accountId, folder, from, readAt).filter { it !in seen })

    override suspend fun keepOldOnly(accountId: String, folder: String, before: Long, starred: Set<String>) =
        delete(dao.release(dao.oldInFolder(accountId, folder, before).filter { it !in starred }))

    override suspend fun forgetOlder(before: Long) = delete(dao.release(dao.oldWithoutStar(before)))

    override suspend fun messages(): List<KeptMessage> = dao.messages()

    override suspend fun attachments(): List<KeptAttachment> = dao.attachments()

    override suspend fun failed(messageId: String, part: String?, attempts: Int, retryAt: Long) =
        if (part == null) dao.bodyFailed(messageId, attempts, retryAt) else dao.attachmentFailed(messageId, part, attempts, retryAt)

    override suspend fun plainRead(messageId: String, retryAt: Long) = dao.plainRead(messageId, retryAt)

    override suspend fun setSize(messageId: String, part: String, size: Long) = dao.setSize(messageId, part, size)

    override fun partial(messageId: String, part: String): PartialFile = files.partial(messageId, part)

    override suspend fun keepAttachment(messageId: String, part: String): Boolean = withContext(Dispatchers.IO) {
        val partial = files.partial(messageId, part)
        // Kept meanwhile from the user's own download: that one is whole, and stays.
        val kept = attachment(messageId, part)?.isFile == true || keep(messageId, part, partial.data)
        partial.delete()
        kept
    }

    /** [file] becomes the kept one. */
    private suspend fun keep(messageId: String, part: String, file: File): Boolean {
        val kept = file.isFile && dao.setKept(messageId, part, file.length()) > 0 && file.renameTo(files.of(messageId, part))
        if (!kept) dao.notKept(messageId, part)
        return kept
    }

    override suspend fun fit(maxBytes: Long, retryAt: Long) {
        val messages = dao.messages()
        val sentAt = messages.associate { it.id to it.sentAt }
        val items = messages.mapNotNull { m -> m.bodyBytes?.let { Kept(m.id, null, m.sentAt, it) } } +
            dao.attachments().mapNotNull { a -> a.keptBytes?.let { Kept(a.messageId, a.part, sentAt[a.messageId] ?: 0, it) } }
        toEvict(items, maxBytes).forEach { item ->
            failed(item.messageId, item.part, 0, retryAt)
            if (item.part == null) dao.dropBody(item.messageId) else {
                dao.notKept(item.messageId, item.part)
                withContext(Dispatchers.IO) { files.delete(item.messageId, item.part) }
            }
        }
    }

    override suspend fun sweepFiles(now: Long) = withContext(Dispatchers.IO) {
        // A file that went away (or was cut) is asked again.
        val (kept, lost) = dao.attachments().filter { it.keptBytes != null }.partition { files.of(it.messageId, it.part).length() == it.keptBytes }
        lost.forEach { dao.notKept(it.messageId, it.part) }
        files.sweep(kept.mapTo(HashSet()) { it.messageId to it.part }, now)
    }

    private suspend fun delete(attachments: List<KeptAttachment>) {
        if (attachments.isNotEmpty()) withContext(Dispatchers.IO) { attachments.forEach { files.delete(it.messageId, it.part) } }
    }

    /**
     * Also checkpoints and vacuums the file, so the deleted mail is not left in its free pages. Marked on disk first: the
     * process may die in the middle, [open] then finishes.
     */
    override suspend fun clear() = withContext(Dispatchers.IO + NonCancellable) {
        // At once: what waits to be written is already too late.
        erases.incrementAndGet()
        // A full disk refuses even that: the erase goes on all the same.
        try {
            files.markErasing()
        } catch (e: IOException) {
            Log.w(TAG, "the erase could not be marked", e)
        }
        writing.withLock {
            // The files first: the database is the slower one, nothing opens them without it, and they leave it room.
            files.clear()
            try {
                db.clearAllTables()
                // The journal beside the file still holds the pages written before: emptied too.
                db.openHelper.writableDatabase.query("PRAGMA wal_checkpoint(TRUNCATE)").use { it.moveToFirst() }
            } catch (e: Exception) {
                // It cannot be opened (a migration that found the disk full) or written: the file itself goes.
                Log.w(TAG, "the mail database could not be emptied, it is deleted", e)
                if (!deleteDatabase()) throw e
            }
        }
        files.erased()
    }

    companion object {
        const val FILE = "mail-cache.db"
        private const val TAG = "RoomMailCache"

        /** The largest attachment kept: `OfflineRules.UNMETERED_MAX` of feature/mail-list. */
        private const val MAX_ADOPTED = 25L * 1024 * 1024

        /** Rows of a folder shown without a network. */
        private const val MAX_FOLDER_ROWS = 2_000

        private const val ROW = "id, accountId, folder, accountColor, subject, fromName, fromEmail, date, snippet, isRead, isStarred, " +
            "hasAttachments, threadId, messageCount, unreadCount, othersStarred, senderVerified"

        /** The app's cache, in its private storage (never backed up: `allowBackup="false"`). */
        fun open(context: Context, name: String = FILE, clock: () -> Long = System::currentTimeMillis): RoomMailCache {
            val files = KeptFiles(context, name)
            if (files.erasePending) {
                // The last erase did not end: finished here, before anything can be read.
                files.clear()
                // The mark stays when the file does, for the next start.
                if (context.deleteDatabase(name) || !context.getDatabasePath(name).exists()) files.erased()
            }
            return RoomMailCache(
                Room.databaseBuilder(context, MailCacheDatabase::class.java, name)
                    .addMigrations(MIGRATION_1_2, MIGRATION_2_3)
                    .fallbackToDestructiveMigration(dropAllTables = true)
                    .build(),
                files,
                clock,
                { context.deleteDatabase(name) },
            )
        }

        /** Gone with the process: for tests. */
        fun inMemory(context: Context): RoomMailCache =
            RoomMailCache(Room.inMemoryDatabaseBuilder(context, MailCacheDatabase::class.java).build(), KeptFiles(context, "memory"))
    }

    /** Closes the file (tests reopening it as the next start would). */
    fun close() = db.close()
}
