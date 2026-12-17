package io.selfhostr.plimail.feature.chat

const val ME = "11111111-1111-4111-8111-111111111111"
const val LEA = "22222222-2222-4222-8222-222222222222"
const val OMAR = "33333333-3333-4333-8333-333333333333"
const val TEAM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const val DM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

fun member(id: String, name: String?, username: String, role: String = "member", online: Boolean = false) =
    """{"id":"$id","username":"$username","displayName":${name?.let { "\"$it\"" } ?: "null"},"role":"$role","online":$online}"""

fun conversation(
    id: String,
    kind: String,
    name: String,
    unread: Int = 0,
    last: String? = "2026-12-17T09:30:00.000Z",
    peer: String? = null,
    mentioned: Boolean = false,
) = """{"id":"$id","kind":"$kind","name":"$name","peer":${peer ?: "null"},"unread":$unread,"mentioned":$mentioned,
  "lastMessageAt":${last?.let { "\"$it\"" } ?: "null"},"lastReadSeq":"0"}"""

fun message(
    id: String,
    seq: Long,
    author: String?,
    name: String,
    text: String,
    at: String = "2026-12-17T09:30:00.000Z",
    conversation: String = TEAM,
    card: String? = null,
) = """{"id":"$id","seq":"$seq","conversationId":"$conversation","authorId":${author?.let { "\"$it\"" } ?: "null"},"authorName":"$name",
  "webhookId":null,"webhook":false,"text":"$text","card":${card ?: "null"},"mentions":[],"createdAt":"$at"}"""

fun page(vararg messages: String, hasMore: Boolean = false) = """{"messages":[${messages.joinToString(",")}],"hasMore":$hasMore}"""

const val ME_IN_ORG = """{"org":{"id":"o1","name":"Atelier Lac"},"role":"member","userId":"$ME"}"""
const val ME_NO_ORG = """{"org":null,"role":null,"userId":"$ME"}"""
