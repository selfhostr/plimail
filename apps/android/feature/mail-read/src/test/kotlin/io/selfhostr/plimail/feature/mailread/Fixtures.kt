package io.selfhostr.plimail.feature.mailread

import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.RecordedRequest
import java.util.concurrent.CopyOnWriteArrayList

const val MESSAGE = "11111111-1111-4111-8111-111111111111"
const val EARLIER = "22222222-2222-4222-8222-222222222222"
const val ACCOUNT = "33333333-3333-4333-8333-333333333333"
const val OTHER_ACCOUNT = "44444444-4444-4444-8444-444444444444"

fun messageJson(id: String = MESSAGE, read: Boolean = false, starred: Boolean = false, extra: String = "", date: String = "2026-12-03T09:42:00.000Z") = """
{"id":"$id","uid":"42","folder":"INBOX","message_id":"<m-$id@exemple.ch>","subject":"Réunion de jeudi",
 "from_name":"Camille Rochat","from_email":"camille.rochat@exemple.ch",
 "to_addresses":[{"name":"","email":"moi@exemple.ch"}],"cc_addresses":null,"reply_to":null,
 "in_reply_to":null,"thread_references":null,"date":"$date","snippet":"Bonjour,",
 "is_read":$read,"is_starred":$starred,"has_attachments":true,"account_id":"$ACCOUNT","account_name":"Travail",
 "account_email":"moi@exemple.ch","account_color":"#7da9ff","delivery_addresses":null,"category":null,
 "list_unsubscribe":null,"list_unsubscribe_post":null,"unsubscribed_at":null$extra}
""".trimIndent()

fun threadItemJson(id: String, read: Boolean = true, date: String = "2026-12-03T09:42:00.000Z") =
    messageJson(id, read = read, date = date, extra = ""","thread_id":"t1","is_bulk":null,"reaction_emoji":null,"is_draft":false,"in_trash":false""")

fun bodyJson(blocked: Boolean = true, attachments: String = """[{"part":"2","filename":"Plan-salle-2.pdf","type":"application/pdf","size":188416,"encoding":"base64","disposition":"attachment"}]""", pgp: String = "null", extra: String = "") = """
{"html":"<p>Bonjour,</p>","darkCss":null,"lightOnly":false,"inlineImagesFitted":false,"text":"Bonjour,",
 "attachments":$attachments,"pgp":$pgp,"hasBlockedRemoteImages":$blocked,"remoteImagesBlocked":$blocked,
 "remoteImagesProxied":${!blocked},"trackersBlocked":0,"senderEmail":null,"senderName":null,
 "forwardedFromEmail":null,"forwardedFromName":null,"forwardedVia":null,"bccAddresses":[]$extra}
""".trimIndent()

fun folderJson(path: String, name: String = path, noSelect: Boolean = false) = """
{"id":"44444444-4444-4444-8444-${path.hashCode().toUInt().toString(16).padStart(12, '0').take(12)}","account_id":"$ACCOUNT","path":"$path","name":"$name",
 "delimiter":"/","special_use":null,"no_select":$noSelect,"total_count":null,"unread_count":null,
 "cached_total_count":null,"cached_unread_count":null,"counts_known":false,"counts_stale":false}
""".trimIndent()

fun json(status: Int, body: String) = MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)

/** Answers by "METHOD /path" (query left out); records every request. 404 for anything else. */
class Routes : Dispatcher() {
    val routes = mutableMapOf<String, () -> MockResponse>()
    val requests = CopyOnWriteArrayList<RecordedRequest>()

    operator fun set(key: String, response: MockResponse) {
        routes[key] = { response }
    }

    override fun dispatch(request: RecordedRequest): MockResponse {
        requests += request
        val key = "${request.method} ${request.requestUrl?.encodedPath}"
        return routes[key]?.invoke() ?: json(404, """{"error":"Not found"}""")
    }

    fun calls(key: String) = requests.filter { "${it.method} ${it.requestUrl?.encodedPath}" == key }
}

fun accountJson(id: String, name: String, email: String) =
    """{"id":"$id","name":"$name","email_address":"$email","color":"#7da9ff","protocol":"imap","imap_skip_tls_verify":false,
  "oauth_public_client":false,"include_in_unified_inbox":true,"notifications_muted":false,"notificationFolders":[],
  "folder_mappings":{},"signature_enabled":false,"categorization_enabled":false,"auto_cc_addresses":[],
  "auto_bcc_addresses":[],"aliases":[],"enabled":true,"sync_error":null}"""
