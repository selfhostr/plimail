package io.selfhostr.plimail.feature.agenda

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import javax.inject.Inject
import javax.inject.Singleton

/** The banners of the agenda, kept until each is dismissed: a save may end when the screen that asked for it is gone. */
@Singleton
class AgendaNotices @Inject constructor() {
    private val _all = MutableStateFlow<List<AgendaNotice>>(emptyList())
    val all: StateFlow<List<AgendaNotice>> = _all.asStateFlow()

    private val _changes = MutableStateFlow(0)

    /** Goes up when a save that outlived its agenda ended: the one on screen now reads its events again. */
    val changes: StateFlow<Int> = _changes.asStateFlow()

    /** Whose they are: moves when the person leaves. */
    @Volatile
    var person = 0
        private set

    /** [person]: as it was when the write began. One that ends after its person left is told to nobody. */
    fun say(notice: AgendaNotice, person: Int = this.person) {
        if (person == this.person) _all.update { all -> all.filterNot { it.replacedBy(notice) } + notice }
    }

    /** One thing at a time is said of a move. */
    private fun AgendaNotice.replacedBy(next: AgendaNotice) = this == next || move != null && move == next.move

    /** The move [id] is over: nothing is left to do about it. */
    fun over(id: String) = _all.update { all -> all.filterNot { it.move == id } }

    fun dismiss(notice: AgendaNotice) = _all.update { it - notice }

    fun changed() = _changes.update { it + 1 }

    /** The person left: the next one is told nothing of theirs. */
    fun forget() {
        person++
        _all.value = emptyList()
    }
}
