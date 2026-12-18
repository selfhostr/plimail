package io.selfhostr.plimail.feature.chat

const val ME = "11111111-1111-4111-8111-111111111111"
const val LEA = "22222222-2222-4222-8222-222222222222"
const val OMAR = "33333333-3333-4333-8333-333333333333"
const val TEAM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const val DM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

fun member(id: String, name: String?, username: String, role: String = "member", online: Boolean = false, extra: String = "") =
    """{"id":"$id","username":"$username","displayName":${name?.let { "\"$it\"" } ?: "null"},$extra"role":"$role","online":$online}"""

fun conversation(
    id: String,
    kind: String,
    name: String,
    unread: Int = 0,
    last: String? = "2026-12-17T09:30:00.000Z",
    peer: String? = null,
    mentioned: Boolean = false,
    lastMessage: String? = null,
) = """{"id":"$id","kind":"$kind","name":"$name","peer":${peer ?: "null"},"unread":$unread,"mentioned":$mentioned,
  "lastMessageAt":${last?.let { "\"$it\"" } ?: "null"},"lastReadSeq":"0","lastMessage":${lastMessage ?: "null"}}"""

fun lastOf(author: String?, name: String, excerpt: String, seq: Long = 5) =
    """{"seq":"$seq","authorId":${author?.let { "\"$it\"" } ?: "null"},"authorName":"$name","excerpt":"$excerpt","createdAt":"2026-12-17T09:30:00.000Z"}"""

fun attachment(id: String, name: String, type: String = "image/png", size: Long = 2048, inline: Boolean = true, w: Int? = 640, h: Int? = 480) =
    """{"id":"$id","filename":"$name","contentType":"$type","size":$size,"width":${w ?: "null"},"height":${h ?: "null"},"inline":$inline,
  "url":"/api/chat/conversations/$TEAM/attachments/$id"}"""

fun message(
    id: String,
    seq: Long,
    author: String?,
    name: String,
    text: String,
    at: String = "2026-12-17T09:30:00.000Z",
    conversation: String = TEAM,
    card: String? = null,
    attachments: List<String> = emptyList(),
    reactions: String = "[]",
    gifs: String = "[]",
    editedAt: String? = null,
    deletedAt: String? = null,
) = """{"id":"$id","seq":"$seq","conversationId":"$conversation","authorId":${author?.let { "\"$it\"" } ?: "null"},"authorName":"$name",
  "webhookId":null,"webhook":false,"text":"$text","card":${card ?: "null"},"mentions":[],"createdAt":"$at",
  "attachments":[${attachments.joinToString(",")}],"reactions":$reactions,"gifs":$gifs,
  "editedAt":${editedAt?.let { "\"$it\"" } ?: "null"},"deletedAt":${deletedAt?.let { "\"$it\"" } ?: "null"}}"""

fun page(vararg messages: String, hasMore: Boolean = false) = """{"messages":[${messages.joinToString(",")}],"hasMore":$hasMore}"""

const val ME_IN_ORG = """{"org":{"id":"o1","name":"Atelier Lac"},"role":"member","userId":"$ME",
  "features":{"gifs":false,"maxAttachmentBytes":26214400},"unreadTotal":0}"""
const val ME_ADMIN = """{"org":{"id":"o1","name":"Atelier Lac"},"role":"admin","userId":"$ME",
  "features":{"gifs":true,"maxAttachmentBytes":1000},"unreadTotal":4}"""
const val ME_NO_ORG = """{"org":null,"role":null,"userId":"$ME"}"""

/** The chat's pickers, faked: a uri maps to the file it would give. */
internal class FakeFiles(private val files: Map<String, PickedFile> = emptyMap(), private val photo: ByteArray = byteArrayOf(1, 2, 3)) : ChatFiles {
    val photoCalls = mutableListOf<String>()

    override suspend fun describe(uri: String): PickedFile = files[uri] ?: throw java.io.FileNotFoundException(uri)

    override suspend fun photoJpeg(uri: String): ByteArray {
        photoCalls += uri
        return photo
    }
}

internal fun pickedFile(name: String, mime: String, bytes: ByteArray) = PickedFile(name, mime, bytes.size.toLong()) { java.io.ByteArrayInputStream(bytes) }
