package io.selfhostr.plimail.core.database

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Embedded
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Transaction
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.room.Upsert
import io.selfhostr.plimail.core.database.MailCache.Companion.MAX_MESSAGES
import io.selfhostr.plimail.core.database.MailCache.Companion.MAX_ROWS
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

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

/** [seq] grows with each opening: the highest ones are the messages kept. */
@Entity(tableName = "messages", indices = [Index("accountId")])
internal data class MessageEntity(
    @PrimaryKey val id: String,
    val accountId: String,
    val detail: String,
    val body: String?,
    val seq: Long,
)

@Dao
internal abstract class MailCacheDao {
    @Query("SELECT * FROM lists WHERE listKey = :key")
    abstract suspend fun listOf(key: String): ListEntity?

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

    @Query("DELETE FROM list_rows WHERE id IN (:ids)")
    abstract suspend fun deleteRows(ids: List<String>)

    @Query("DELETE FROM messages WHERE id IN (:ids)")
    abstract suspend fun deleteMessages(ids: List<String>)

    @Query("SELECT json FROM kept_values WHERE `key` = :key")
    abstract suspend fun value(key: String): String?

    @Upsert
    abstract suspend fun putValue(value: ValueEntity)

    @Query("SELECT * FROM messages WHERE id = :id")
    abstract suspend fun message(id: String): MessageEntity?

    @Query("SELECT MAX(seq) FROM messages")
    abstract suspend fun lastSeq(): Long?

    @Upsert
    abstract suspend fun putMessage(message: MessageEntity)

    @Query("UPDATE messages SET body = :body WHERE id = :id")
    abstract suspend fun setBody(id: String, body: String)

    @Query("DELETE FROM messages WHERE id NOT IN (SELECT id FROM messages ORDER BY seq DESC LIMIT :max)")
    abstract suspend fun trimMessages(max: Int)

    @Query("DELETE FROM list_rows WHERE accountId NOT IN (:ids)")
    abstract suspend fun deleteRowsOfOtherAccounts(ids: List<String>)

    @Query("DELETE FROM list_rows WHERE listKey IN (SELECT listKey FROM lists WHERE listAccountId NOT IN (:ids))")
    abstract suspend fun deleteListRowsOfOtherAccounts(ids: List<String>)

    @Query("DELETE FROM lists WHERE listAccountId NOT IN (:ids)")
    abstract suspend fun deleteListsOfOtherAccounts(ids: List<String>)

    @Query("DELETE FROM kept_values WHERE accountId NOT IN (:ids)")
    abstract suspend fun deleteValuesOfOtherAccounts(ids: List<String>)

    @Query("DELETE FROM messages WHERE accountId NOT IN (:ids)")
    abstract suspend fun deleteMessagesOfOtherAccounts(ids: List<String>)

    @Transaction
    open suspend fun replaceList(key: String, accountId: String?, rows: List<CachedRow>, total: Int) {
        deleteRowsOf(key)
        insertRows(rows.take(MAX_ROWS).mapIndexed { i, row -> ListRowEntity(key, i, row) })
        putList(ListEntity(key, accountId, total))
    }

    @Transaction
    open suspend fun appendList(key: String, accountId: String?, rows: List<CachedRow>, total: Int) {
        // Pages appended to a list never kept (its first page was not written) would be a list with a hole.
        if (listOf(key) == null) return
        val start = (lastPosition(key) ?: -1) + 1
        insertRows(rows.mapIndexed { i, row -> ListRowEntity(key, start + i, row) })
        trimRows(key, MAX_ROWS)
        putList(ListEntity(key, accountId, total))
    }

    @Transaction
    open suspend fun updateFlags(rows: List<CachedRow>) {
        rows.forEach { setFlags(it.id, it.isRead, it.isStarred, it.unreadCount) }
    }

    @Transaction
    open suspend fun remove(ids: List<String>) {
        ids.chunked(CHUNK).forEach {
            deleteRows(it)
            deleteMessages(it)
        }
    }

    @Transaction
    open suspend fun putMessage(id: String, accountId: String, detail: String) {
        val body = message(id)?.body
        putMessage(MessageEntity(id, accountId, detail, body, (lastSeq() ?: 0) + 1))
        trimMessages(MAX_MESSAGES)
    }

    @Transaction
    open suspend fun keepAccounts(ids: List<String>) {
        deleteRowsOfOtherAccounts(ids)
        deleteListRowsOfOtherAccounts(ids)
        deleteListsOfOtherAccounts(ids)
        deleteValuesOfOtherAccounts(ids)
        deleteMessagesOfOtherAccounts(ids)
    }

    private companion object {
        /** Below SQLite's 999 bound parameters. */
        const val CHUNK = 500
    }
}

@Database(
    entities = [ListEntity::class, ListRowEntity::class, ValueEntity::class, MessageEntity::class],
    version = 2,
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

class RoomMailCache internal constructor(private val db: MailCacheDatabase) : MailCache {
    private val dao = db.dao()

    override suspend fun list(key: String): CachedList? {
        val list = dao.listOf(key) ?: return null
        return CachedList(dao.rowsOf(key).map { it.row }, list.total)
    }

    override suspend fun replaceList(key: String, accountId: String?, rows: List<CachedRow>, total: Int) =
        dao.replaceList(key, accountId, rows, total)

    override suspend fun appendList(key: String, accountId: String?, rows: List<CachedRow>, total: Int) =
        dao.appendList(key, accountId, rows, total)

    override suspend fun updateFlags(rows: List<CachedRow>) = dao.updateFlags(rows)

    override suspend fun remove(ids: Collection<String>) = dao.remove(ids.toList())

    override suspend fun value(key: String): String? = dao.value(key)

    override suspend fun putValue(key: String, accountId: String?, json: String) = dao.putValue(ValueEntity(key, accountId, json))

    override suspend fun message(id: String): CachedMessage? =
        dao.message(id)?.let { CachedMessage(it.id, it.accountId, it.detail, it.body) }

    override suspend fun putMessage(id: String, accountId: String, detail: String) = dao.putMessage(id, accountId, detail)

    override suspend fun putBody(id: String, body: String) = dao.setBody(id, body)

    override suspend fun keepAccounts(accountIds: Set<String>) = dao.keepAccounts(accountIds.toList())

    /** Also checkpoints and vacuums the file, so the deleted mail is not left in its free pages. */
    override suspend fun clear() = withContext(Dispatchers.IO) { db.clearAllTables() }

    companion object {
        const val FILE = "mail-cache.db"

        /** The app's cache, in its private storage (never backed up: `allowBackup="false"`). */
        fun open(context: Context, name: String = FILE): RoomMailCache = RoomMailCache(
            Room.databaseBuilder(context, MailCacheDatabase::class.java, name)
                .addMigrations(MIGRATION_1_2)
                .fallbackToDestructiveMigration(dropAllTables = true)
                .build(),
        )

        /** Gone with the process: for tests. */
        fun inMemory(context: Context): RoomMailCache =
            RoomMailCache(Room.inMemoryDatabaseBuilder(context, MailCacheDatabase::class.java).build())
    }

    /** Closes the file (tests reopening it as the next start would). */
    fun close() = db.close()
}
