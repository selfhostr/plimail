package io.selfhostr.plimail.feature.chat

/** The search over the list: the names of what it holds (the hidden conversations too), without asking the server. */
internal object ChatSearch {
    data class Found(val people: List<PersonEntry> = emptyList(), val teams: List<ConversationRow> = emptyList(), val bots: List<ConversationRow> = emptyList()) {
        val isEmpty: Boolean get() = people.isEmpty() && teams.isEmpty() && bots.isEmpty()
    }

    /** [asked]: folded and trimmed. Empty, it is the list itself. */
    fun find(state: ChatListUiState, asked: String): Found {
        fun ConversationRow.matches() = asked in conversation.name.fold() || asked in conversation.peer?.username.orEmpty().fold()
        // Looked for by its name, a hidden conversation is found.
        val hidden = if (asked.isEmpty()) emptyList() else state.hidden
        val (hiddenTeams, hiddenDirects) = hidden.partition { it.conversation.isTeam }
        val people = state.people + hiddenDirects.map { PersonEntry.Existing(it) }
        return Found(
            people = people.filter {
                when (it) {
                    is PersonEntry.Existing -> it.row.matches()
                    is PersonEntry.Other -> asked in it.member.label.fold() || asked in it.member.username.fold()
                }
            },
            teams = (state.teams + hiddenTeams).filter { it.matches() },
            bots = state.botRows.filter { it.matches() },
        )
    }
}
