package io.selfhostr.plimail.feature.maillist

import io.selfhostr.plimail.feature.maillist.data.FolderNode
import io.selfhostr.plimail.feature.maillist.data.TreeEntry
import io.selfhostr.plimail.feature.maillist.data.folderTree
import io.selfhostr.plimail.feature.maillist.data.openFolder
import io.selfhostr.plimail.feature.maillist.data.revealFolder
import io.selfhostr.plimail.feature.maillist.data.toggleFolder
import io.selfhostr.plimail.feature.maillist.data.visibleFolders
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class FolderTreeTest {
    private fun entry(path: String, unread: Int = 0, special: Boolean = false, delimiter: String? = "/") =
        TreeEntry(path, delimiter, unread, special, path)

    private fun <T> FolderNode<T>.text(): String = name + if (children.isEmpty()) "" else children.joinToString(",", "(", ")") { it.text() }

    private fun <T> List<FolderNode<T>>.text() = joinToString(" ") { it.text() }

    private fun rows(tree: List<FolderNode<String>>, open: Set<String>) = visibleFolders(tree, open).map { "${it.depth}:${it.node.path}" }

    private val sample = folderTree(
        listOf(
            entry("INBOX", unread = 2, special = true),
            entry("Clients", unread = 1),
            entry("Clients/Durand"),
            entry("Clients/Durand/Factures", unread = 4),
            entry("Clients/Rey", unread = 2),
            entry("Projets"),
            entry("Projets/Site"),
        ),
    )

    @Test
    fun `levels in the given order, the leaf as the name`() {
        assertEquals("INBOX Clients(Durand(Factures),Rey) Projets(Site)", sample.text())
    }

    @Test
    fun `a node's total is its own unread and everything below`() {
        val clients = sample[1]
        assertEquals(1, clients.unread)
        assertEquals(7, clients.total)
        assertEquals(4, clients.children[0].total)
        assertEquals(2, sample[0].total)
    }

    @Test
    fun `a parent the server does not list still makes a row, without a folder`() {
        val tree = folderTree(listOf(entry("Archives.2024.Banque", delimiter = ".", unread = 3)))
        assertEquals("Archives(2024(Banque))", tree.text())
        assertNull(tree[0].value)
        assertNull(tree[0].children[0].value)
        assertEquals(3, tree[0].total)
    }

    @Test
    fun `no delimiter, no levels`() {
        assertEquals("a/b c.d", folderTree(listOf(entry("a/b", delimiter = null), entry("c.d", delimiter = ""))).text())
    }

    @Test
    fun `special folders stay at the top, what is under them stays under them`() {
        val tree = folderTree(
            listOf(
                entry("INBOX", special = true),
                entry("[Gmail]/Sent", special = true),
                entry("[Gmail]"),
                entry("[Gmail]/Sent/Old"),
                entry("[Gmail]/Starred"),
            ),
        )
        assertEquals("INBOX Sent(Old) [Gmail](Starred)", tree.text())
    }

    @Test
    fun `everything under INBOX (Courier) is not a subfolder of the inbox`() {
        val tree = folderTree(
            listOf(
                entry("INBOX", special = true, delimiter = "."),
                entry("INBOX.Sent", special = true, delimiter = "."),
                entry("INBOX.Clients", delimiter = "."),
                entry("INBOX.Clients.Rey", delimiter = "."),
            ),
        )
        assertEquals("INBOX Sent Clients(Rey)", tree.text())
    }

    @Test
    fun `closed by default, opening a folder closes its siblings and only them`() {
        assertEquals(listOf("0:INBOX", "0:Clients", "0:Projets"), rows(sample, emptySet()))
        var open = toggleFolder(sample, emptySet(), "Clients")
        open = toggleFolder(sample, open, "Clients/Durand")
        assertEquals(setOf("Clients", "Clients/Durand"), open)
        assertEquals(
            listOf("0:INBOX", "0:Clients", "1:Clients/Durand", "2:Clients/Durand/Factures", "1:Clients/Rey", "0:Projets"),
            rows(sample, open),
        )
        open = toggleFolder(sample, open, "Projets")
        // Clients closes; what was open inside it is remembered.
        assertEquals(setOf("Clients/Durand", "Projets"), open)
        assertEquals(listOf("0:INBOX", "0:Clients", "0:Projets", "1:Projets/Site"), rows(sample, open))
        assertEquals(setOf("Clients/Durand", "Clients"), openFolder(sample, open, "Clients"))
        assertEquals(setOf("Clients/Durand"), toggleFolder(sample, open, "Projets"))
    }

    @Test
    fun `revealing a folder opens the path down to it, not the folder itself`() {
        assertEquals(setOf("Clients", "Clients/Durand"), revealFolder(sample, setOf("Projets"), "Clients/Durand/Factures"))
        assertEquals(setOf("Projets"), revealFolder(sample, setOf("Projets"), "Nothing"))
    }

    @Test
    fun `400 folders over 5 levels`() {
        val paths = buildList {
            for (a in 0 until 5) for (b in 0 until 4) for (c in 0 until 4) for (d in 0 until 5) add("a$a/b$b/c$c/d$d/e")
        }
        val started = System.nanoTime()
        val tree = folderTree(paths.map { entry(it, unread = 1) })
        val rows = visibleFolders(tree, revealFolder(tree, emptySet(), paths.last()))
        assertTrue(System.nanoTime() - started < 1_000_000_000)
        assertEquals(400, tree.sumOf { it.total })
        assertEquals(5 + 4 + 4 + 5 + 1, rows.size)
    }
}
