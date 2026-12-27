package io.selfhostr.plimail.feature.maillist.data

import io.selfhostr.plimail.api.models.MailFolder

/** What the list shows: the unified INBOX of every account, one folder of one account, or one label. */
sealed interface Mailbox {
    data object Unified : Mailbox

    data class Folder(val accountId: String, val path: String) : Mailbox

    /** Every message that holds the label, in every account (`mail.listMessages` with `label`). */
    data class Label(val id: String, val name: String) : Mailbox

    /** The Promotions folders of the accounts that file them, together. */
    data object Promotions : Mailbox

    companion object {
        fun inbox(accountId: String) = Folder(accountId, "INBOX")
    }
}

/** How a folder is named on screen: the French name of a special folder, else its own name. */
sealed interface FolderKind {
    data object Inbox : FolderKind
    data object Drafts : FolderKind
    data object Sent : FolderKind
    data object Archive : FolderKind
    data object Junk : FolderKind
    data object Trash : FolderKind
    data class Other(val name: String) : FolderKind
}

/** Special folders first, in the order of the mockup, then the others by path. */
fun MailFolder.kind(): FolderKind = when {
    path.equals("INBOX", ignoreCase = true) || specialUse.equals("\\Inbox", ignoreCase = true) -> FolderKind.Inbox
    specialUse.equals("\\Drafts", ignoreCase = true) -> FolderKind.Drafts
    specialUse.equals("\\Sent", ignoreCase = true) -> FolderKind.Sent
    specialUse.equals("\\Archive", ignoreCase = true) -> FolderKind.Archive
    specialUse.equals("\\Junk", ignoreCase = true) -> FolderKind.Junk
    specialUse.equals("\\Trash", ignoreCase = true) -> FolderKind.Trash
    else -> FolderKind.Other(name)
}

private fun FolderKind.rank(): Int = when (this) {
    FolderKind.Inbox -> 0
    FolderKind.Drafts -> 1
    FolderKind.Sent -> 2
    FolderKind.Archive -> 3
    FolderKind.Junk -> 4
    FolderKind.Trash -> 5
    is FolderKind.Other -> 6
}

fun List<MailFolder>.sortedForDisplay(): List<MailFolder> =
    sortedWith(compareBy<MailFolder> { it.kind().rank() }.thenBy { it.path.lowercase() })

/** Unread messages of a folder: the server's count when known, else the cached one. */
val MailFolder.unread: Int get() = unreadCount ?: cachedUnreadCount ?: 0

/** Nesting depth from the path and the delimiter (`Projets/2026` is 1). */
val MailFolder.depth: Int
    get() = delimiter?.takeIf { it.isNotEmpty() }?.let { d -> path.split(d).size - 1 }?.coerceAtLeast(0) ?: 0
