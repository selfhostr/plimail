package io.selfhostr.plimail.feature.maillist

import kotlinx.coroutines.flow.MutableStateFlow
import javax.inject.Inject
import javax.inject.Singleton

/** What « Boîtes » has open: one mailbox at most, and the folders opened in each. */
data class OpenMenu(val account: String? = null, val folders: Map<String, Set<String>> = emptyMap())

/** Kept while the app runs: the page is made anew at each visit. */
@Singleton
class FolderMenuMemory @Inject constructor() {
    val open = MutableStateFlow(OpenMenu())
}
