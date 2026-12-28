package io.selfhostr.plimail.feature.chat

// « Personnes »: every member of the organisation, the people the user already talks to first, then the others by name.
// An external user is in the same list (chat.members gives them the people they know, external ones included); only
// creating a group or a voice room stays hidden from them (`createChannels`).

/** A line of « Personnes »: a conversation that exists, or a member who has none yet (it is made when the user opens it). */
internal sealed interface PersonEntry {
    val key: String

    data class Existing(val row: ConversationRow) : PersonEntry {
        override val key: String get() = "c:" + row.conversation.id
    }

    data class Other(val member: ChatMember) : PersonEntry {
        override val key: String get() = "m:" + member.id
    }
}

/**
 * The lines of « Personnes »: [directs] (the shown direct messages, in the server's order: the most recent first), then
 * the [members] with no conversation, by name (accents and case ignored), the user themselves left out. A member whose
 * conversation is [hidden] is not listed twice: it comes back under « Salons masqués », or by a new message.
 */
internal fun peopleEntries(
    directs: List<ConversationRow>,
    hidden: List<ConversationRow>,
    members: List<ChatMember>,
    myId: String,
): List<PersonEntry> {
    val withConversation = (directs + hidden).mapNotNull { it.conversation.peer?.id }.toSet()
    val others = members
        .filter { it.id != myId && it.id !in withConversation }
        .sortedWith(compareBy({ it.label.fold() }, { it.username.fold() }))
    return directs.map { PersonEntry.Existing(it) } + others.map { PersonEntry.Other(it) }
}
