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

    fun say(notice: AgendaNotice) = _all.update { it - notice + notice }

    fun dismiss(notice: AgendaNotice) = _all.update { it - notice }

    fun changed() = _changes.update { it + 1 }

    /** The person left: the next one is told nothing of theirs. */
    fun forget() {
        _all.value = emptyList()
    }
}
