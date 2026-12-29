package io.selfhostr.plimail.feature.maillist.data

/** What the tree needs to know of a folder; [value] comes back on its node. */
data class TreeEntry<T>(
    val path: String,
    val delimiter: String?,
    val unread: Int,
    /** INBOX or a special folder: it stays at the top of the account, wherever its path puts it. */
    val special: Boolean,
    val value: T,
)

/** A folder and its subfolders. [value] is null for a parent the server does not list as a folder. */
class FolderNode<T>(
    val path: String,
    /** The last level of [path], what a row without a [value] is named. */
    val name: String,
    val value: T?,
    val unread: Int,
    val children: List<FolderNode<T>>,
) {
    /** Unread here and in every folder below: what the closed row says. */
    val total: Int = unread + children.sumOf { it.total }
}

/** A node on screen, [depth] levels under the top of its account. */
data class VisibleFolder<T>(val node: FolderNode<T>, val depth: Int)

/**
 * INBOX and its delimiter when every other folder sits under INBOX (Courier): those are then the account's own top
 * folders, not subfolders of the inbox. Else nothing.
 */
fun <T> inboxPrefix(entries: List<TreeEntry<T>>): String {
    val inbox = entries.firstOrNull { it.path.equals("INBOX", ignoreCase = true) } ?: return ""
    val delimiter = inbox.delimiter?.takeIf { it.isNotEmpty() } ?: return ""
    val prefix = inbox.path + delimiter
    val others = entries.filter { it.path != inbox.path }
    return if (others.isNotEmpty() && others.all { it.path.startsWith(prefix) }) prefix else ""
}

/**
 * The tree of an account's folders, each level in the order of [entries] (special folders first, then by path).
 * The levels come from each folder's own delimiter; [prefix] is left out of them (see [inboxPrefix]).
 */
fun <T> folderTree(entries: List<TreeEntry<T>>, prefix: String = inboxPrefix(entries)): List<FolderNode<T>> {
    class Draft(val path: String, val name: String) {
        var entry: TreeEntry<T>? = null
        var attached = false
        val children = ArrayList<Draft>()

        fun build(): FolderNode<T> = FolderNode(path, name, entry?.value, entry?.unread ?: 0, children.map { it.build() })
    }

    val roots = ArrayList<Draft>()
    val drafts = HashMap<String, Draft>()
    val listed = entries.associateBy { it.path }

    fun place(path: String, delimiter: String?): Draft {
        val draft = drafts.getOrPut(path) { Draft(path, FolderRules.leaf(path, delimiter)) }
        if (draft.attached) return draft
        draft.attached = true
        draft.entry = listed[path]
        val from = if (prefix.isNotEmpty() && path.startsWith(prefix)) prefix.length else 0
        val cut = delimiter?.takeIf { it.isNotEmpty() && draft.entry?.special != true }
            ?.let { d -> path.lastIndexOf(d).takeIf { it > from } }
        if (cut == null) roots.add(draft) else place(path.substring(0, cut), delimiter).children.add(draft)
        return draft
    }

    entries.forEach { place(it.path, it.delimiter) }
    return roots.map { it.build() }
}

/** The rows to draw, top to bottom: every top folder, and the children of the [open] ones. */
fun <T> visibleFolders(tree: List<FolderNode<T>>, open: Set<String>): List<VisibleFolder<T>> = buildList {
    fun walk(nodes: List<FolderNode<T>>, depth: Int) {
        nodes.forEach { node ->
            add(VisibleFolder(node, depth))
            if (node.path in open) walk(node.children, depth + 1)
        }
    }
    walk(tree, 0)
}

/** The nodes from the top of the account down to [path], itself last; empty when the tree has no such folder. */
fun <T> chainTo(tree: List<FolderNode<T>>, path: String): List<FolderNode<T>> {
    tree.forEach { node ->
        if (node.path == path) return listOf(node)
        val below = chainTo(node.children, path)
        if (below.isNotEmpty()) return listOf(node) + below
    }
    return emptyList()
}

private fun <T> siblingsOf(tree: List<FolderNode<T>>, path: String): List<FolderNode<T>> {
    val chain = chainTo(tree, path)
    return if (chain.size < 2) tree else chain[chain.size - 2].children
}

/** [open] with [path] open and its siblings closed. */
fun <T> openFolder(tree: List<FolderNode<T>>, open: Set<String>, path: String): Set<String> =
    open - siblingsOf(tree, path).mapTo(HashSet()) { it.path } + path

/** The chevron of [path]: closes it, or opens it and closes its siblings. */
fun <T> toggleFolder(tree: List<FolderNode<T>>, open: Set<String>, path: String): Set<String> =
    if (path in open) open - path else openFolder(tree, open, path)

/** [open] with every folder above [path] open, so that its row shows. */
fun <T> revealFolder(tree: List<FolderNode<T>>, open: Set<String>, path: String): Set<String> =
    chainTo(tree, path).dropLast(1).fold(open) { set, node -> openFolder(tree, set, node.path) }
