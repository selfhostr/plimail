package io.selfhostr.plimail.feature.maillist.data

import io.selfhostr.plimail.api.models.MailFolder

/**
 * What the app may do to a folder, as the server decides it (`mail.moveFolder`, `mail.renameFolder`,
 * `mail.deleteFolder`) and as iOS (`FolderRules`) and the web column (`screens/mail/folderMove.ts`) grey it out:
 * INBOX and the special folders keep their place and their name, so the app and other mail clients find them
 * where they expect.
 */
object FolderRules {
    /** A folder that is not INBOX or special: the only ones that can be renamed, moved or deleted. */
    fun isOwn(folder: MailFolder): Boolean = folder.kind() is FolderKind.Other

    /** Whether [path] is [of] or inside it. */
    fun isUnder(path: String, of: String, delimiter: String?): Boolean =
        path == of || (!delimiter.isNullOrEmpty() && path.startsWith(of + delimiter))

    /** The last level of [path]. */
    fun leaf(path: String, delimiter: String?): String {
        val d = delimiter?.takeIf { it.isNotEmpty() } ?: return path
        val cut = path.lastIndexOf(d)
        return if (cut >= 0) path.substring(cut + d.length) else path
    }

    /** INBOX and its delimiter when every other folder sits under INBOX (Courier), else nothing, as the server. */
    private fun rootPrefix(list: List<MailFolder>, delimiter: String): String {
        val inbox = list.firstOrNull { it.path.equals("INBOX", ignoreCase = true) } ?: return ""
        val others = list.filter { it.path != inbox.path }
        if (others.isEmpty()) return ""
        val prefix = inbox.path + delimiter
        return if (others.all { it.path.startsWith(prefix) }) prefix else ""
    }

    /** The path [folder] would take under [target] (null: the top of the account); null when the server has no hierarchy. */
    fun movedPath(list: List<MailFolder>, folder: MailFolder, target: String?): String? {
        val d = folder.delimiter?.takeIf { it.isNotEmpty() } ?: return if (target == null) folder.path else null
        val leaf = leaf(folder.path, d)
        return if (target == null) rootPrefix(list, d) + leaf else target + d + leaf
    }

    /** The parent the folder has now, as a move target: where « Annuler » takes it back to. */
    fun currentParent(list: List<MailFolder>, folder: MailFolder): String? {
        val d = folder.delimiter?.takeIf { it.isNotEmpty() } ?: return null
        val cut = folder.path.lastIndexOf(d)
        if (cut < 0) return null
        val parent = folder.path.substring(0, cut)
        return if (parent + d == rootPrefix(list, d)) null else parent
    }

    enum class Check { Ok, Same, Protected, IntoItself, Exists, NoHierarchy }

    /** Whether [folder] can go under [target], as the server would answer. */
    fun check(list: List<MailFolder>, folder: MailFolder, target: String?): Check {
        val d = folder.delimiter
        if (list.any { isUnder(it.path, folder.path, d) && !isOwn(it) }) return Check.Protected
        if (target != null && isUnder(target, folder.path, d)) return Check.IntoItself
        val next = movedPath(list, folder, target) ?: return Check.NoHierarchy
        if (next == folder.path) return Check.Same
        if (taken(list, next)) return Check.Exists
        return Check.Ok
    }

    /** Subfolders at any depth. */
    fun subfolders(list: List<MailFolder>, folder: MailFolder): Int {
        val d = folder.delimiter?.takeIf { it.isNotEmpty() } ?: return 0
        return list.count { it.path.startsWith(folder.path + d) }
    }

    /** The account's usual delimiter, `/` when it has no folder yet (as the server's `delimiterOf`). */
    private fun delimiterOf(list: List<MailFolder>): String =
        list.mapNotNull { it.delimiter?.takeIf { d -> d.isNotEmpty() } }.groupingBy { it }.eachCount().maxByOrNull { it.value }?.key ?: "/"

    /**
     * The path `mail.createFolder` would give [name] under [parentPath]: its levels (split on `/`) joined with the
     * account's delimiter. Only to see beforehand that a folder of that name is already there.
     */
    fun createdPath(list: List<MailFolder>, name: String, parentPath: String?): String {
        val d = list.firstOrNull { it.path == parentPath }?.delimiter?.takeIf { it.isNotEmpty() } ?: delimiterOf(list)
        val segments = name.trim().split('/').filter { it.isNotEmpty() }
        return (listOfNotNull(parentPath) + segments).joinToString(d)
    }

    /** The path `mail.renameFolder` gives [folder] renamed to [newName]: its last level replaced. */
    fun renamedPath(folder: MailFolder, newName: String): String {
        val d = folder.delimiter?.takeIf { it.isNotEmpty() } ?: "/"
        val cut = folder.path.lastIndexOf(d)
        return if (cut >= 0) folder.path.substring(0, cut + d.length) + newName.trim() else newName.trim()
    }

    /** A folder already has [path] (INBOX in any case). */
    fun taken(list: List<MailFolder>, path: String): Boolean =
        path.equals("INBOX", ignoreCase = true) || list.any { it.path == path }

    enum class NameError { Empty, TooLong, Invalid }

    /** The rules of the server and of the web's `folderNameError`: a name, at most 255 characters, no control character. */
    fun nameError(name: String): NameError? {
        val trimmed = name.trim()
        return when {
            trimmed.isEmpty() -> NameError.Empty
            trimmed.length > 255 -> NameError.TooLong
            trimmed.any { it.code < 0x20 || it.code == 0x7f } -> NameError.Invalid
            else -> null
        }
    }
}
