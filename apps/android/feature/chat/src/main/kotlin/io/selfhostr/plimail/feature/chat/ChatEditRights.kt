package io.selfhostr.plimail.feature.chat

/**
 * Who may edit a chat message: the contract's `mayEditChatMessage` (packages/contract/src/chatRights.ts), the one rule the
 * server applies and the web shows its pencil by.
 * - The author edits their own message anywhere (an external person too); a webhook's message has no author.
 * - In a posts channel every member who is in the channel edits any POST, a webhook's included; an external person does not.
 * - A reply of a post is somebody's word: its author and the administrators.
 * - An ordinary channel or a direct message: the author only.
 */
internal object ChatEditRights {
    fun mayEdit(
        authorId: String?,
        webhook: Boolean,
        parentId: String?,
        viewerId: String,
        orgAdmin: Boolean,
        external: Boolean,
        inPostsChannel: Boolean,
    ): Boolean {
        if (!webhook && authorId != null && authorId.equals(viewerId, ignoreCase = true)) return true
        if (!inPostsChannel || external) return false
        return if (parentId != null) orgAdmin else true
    }

    /** Whether the editor is somebody else than the author, so that the edit says who made it. */
    fun editedByOther(authorId: String?, webhook: Boolean, viewerId: String): Boolean =
        webhook || authorId == null || !authorId.equals(viewerId, ignoreCase = true)
}

/** The last editor, when it was not the author (v2.x `editedBy`); null otherwise and on an older server. */
@kotlinx.serialization.Serializable
data class ChatEditor(val id: String, val name: String)

/** The body of `chat.editMessage`: the title only when given, `expectedEditedAt` only when checked (null is « never edited »). */
internal fun editBody(text: String, title: String?, check: Boolean, expected: String?): kotlinx.serialization.json.JsonObject =
    kotlinx.serialization.json.buildJsonObject {
        put("text", kotlinx.serialization.json.JsonPrimitive(text))
        if (title != null) put("title", kotlinx.serialization.json.JsonPrimitive(title))
        if (check) put("expectedEditedAt", if (expected == null) kotlinx.serialization.json.JsonNull else kotlinx.serialization.json.JsonPrimitive(expected))
    }
