package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.core.auth.ConversationGrouping
import io.selfhostr.plimail.core.auth.InMemoryConversationGroupingPrefs
import io.selfhostr.plimail.core.testing.MockServer
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import kotlinx.coroutines.flow.first
import java.time.ZoneId
import java.time.ZonedDateTime
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/** 3 December 2026, noon in Zurich: « Aujourd'hui » is the 3rd. */
val NOON = ZonedDateTime.of(2026, 12, 3, 12, 0, 0, 0, ZoneId.of("Europe/Zurich"))

const val ACCOUNT_A = "aaaaaaaa-0000-4000-8000-000000000001"
const val ACCOUNT_B = "bbbbbbbb-0000-4000-8000-000000000002"

/**
 * Answers by method and path (the screen calls several routes at once, so a FIFO queue would race), and
 * records every request for [take].
 */
class Routes(mock: MockServer) {
    private val answers = ConcurrentHashMap<String, ArrayDeque<MockResponse>>()
    private val seen = LinkedBlockingQueue<RecordedRequest>()

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                seen.add(request)
                val key = "${request.method} ${request.requestUrl!!.encodedPath}"
                val queue = answers[key] ?: return MockResponse().setResponseCode(404).setBody("""{"error":"Not found"}""")
                return synchronized(queue) { if (queue.size > 1) queue.removeFirst() else queue.first() }
            }
        }
    }

    /** Answers [body] to `METHOD /path`; several calls queue answers, the last one repeats. */
    fun on(route: String, status: Int, body: String): Routes {
        val response = MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)
        answers.getOrPut(route) { ArrayDeque() }.let { synchronized(it) { it.addLast(response) } }
        return this
    }

    /** Answers [body] to `METHOD /path` from now on, whatever was queued. */
    fun replace(route: String, status: Int, body: String): Routes {
        answers.remove(route)
        return on(route, status, body)
    }

    /** The next request to `METHOD /path`, skipping the others; fails after 5 s. */
    fun take(route: String): RecordedRequest {
        while (true) {
            val r = seen.poll(5, TimeUnit.SECONDS) ?: error("no request to $route")
            if ("${r.method} ${r.requestUrl!!.encodedPath}" == route) return r
        }
    }

    /** Requests to `METHOD /path` made so far, without waiting. */
    fun count(route: String): Int = seen.count { "${it.method} ${it.requestUrl!!.encodedPath}" == route }
}

fun row(
    id: String,
    date: String,
    from: String = "Camille Rochat",
    subject: String = "Réunion de jeudi",
    read: Boolean = false,
    starred: Boolean = false,
    attachments: Boolean = false,
    account: String = ACCOUNT_A,
    count: Int = 1,
    unread: Int = if (read) 0 else 1,
    labels: List<String> = emptyList(),
) = """{"id":"$id","uid":"1","folder":"INBOX","message_id":"<$id@x>","subject":"$subject","from_name":"$from",
  "from_email":"c@exemple.ch","to_addresses":[],"cc_addresses":null,"reply_to":null,"in_reply_to":null,
  "thread_references":null,"date":"$date","snippet":"Bonjour, je vous propose de décaler à 14 h.","is_read":$read,
  "is_starred":$starred,"has_attachments":$attachments,"account_id":"$account","account_name":"Noé",
  "account_email":"noe@exemple.ch","account_color":"#7da9ff","delivery_addresses":null,"thread_id":"t-$id",
  "reply_from_name":null,"reply_from_email":null,"reply_subject":null,"category":null,"list_unsubscribe":null,
  "list_unsubscribe_post":null,"is_bulk":null,"reaction_emoji":null,"has_contact_photo":false,
  "message_count":$count,"unread_count":$unread,"others_starred":false,"labels":[${labels.joinToString(",") { "\"$it\"" }}]}"""

fun list(vararg rows: String, next: String? = null) =
    """{"messages":[${rows.joinToString(",")}],"total":${rows.size},"threaded":true,"nextCursor":${next?.let { "\"$it\"" } ?: "null"}}"""

fun account(id: String, name: String, email: String, color: String, syncError: String? = null) =
    """{"id":"$id","name":"$name","email_address":"$email","color":"$color","protocol":"imap","imap_skip_tls_verify":false,
  "oauth_public_client":false,"include_in_unified_inbox":true,"notifications_muted":false,"notificationFolders":[],
  "folder_mappings":{},"signature_enabled":false,"categorization_enabled":false,"auto_cc_addresses":[],
  "auto_bcc_addresses":[],"aliases":[],"enabled":true,"sync_error":${syncError?.let { "\"$it\"" } ?: "null"}}"""

fun folder(account: String, path: String, name: String, special: String? = null, unread: Int? = null, synced: Boolean = true) =
    """{"id":"${java.util.UUID.nameUUIDFromBytes((account + path).toByteArray())}","account_id":"$account","path":"$path",
  "name":"$name","delimiter":"/","special_use":${special?.let { "\"\\\\$it\"" } ?: "null"},"no_select":false,
  "total_count":10,"unread_count":${unread ?: "null"},"cached_total_count":10,"cached_unread_count":${unread ?: "null"},
  "counts_known":true,"counts_stale":false,"synced":$synced}"""

/**
 * The first value matching [predicate], within 5 s of wall-clock time. The tests run in `runBlocking`, not
 * `runTest`: the view model's toasts wait on `delay`, which virtual time would skip before they are seen.
 */
suspend fun <T> kotlinx.coroutines.flow.Flow<T>.await(predicate: (T) -> Boolean): T =
    kotlinx.coroutines.withTimeout(5_000) { first(predicate) }

const val LABEL_BILLS = "55555555-5555-4555-8555-555555555555"
const val LABEL_WORK = "66666666-6666-4666-8666-666666666666"

fun labels() = """{"labels":[
  {"id":"$LABEL_BILLS","name":"Factures","color":"#ff8800","keyword":"k1","created_at":"2026-12-01T00:00:00.000Z"},
  {"id":"$LABEL_WORK","name":"Travail","color":"#3366ff","keyword":"k2","created_at":"2026-12-01T00:00:00.000Z"}]}"""

/**
 * « Regrouper les mails par conversation », kept on the phone. On unless a test says otherwise: most tests read
 * conversation rows; the default of the app (off) has its own tests.
 */
fun MockServer.grouping(on: Boolean = true) = ConversationGrouping(InMemoryConversationGroupingPrefs(on), api(), api())
