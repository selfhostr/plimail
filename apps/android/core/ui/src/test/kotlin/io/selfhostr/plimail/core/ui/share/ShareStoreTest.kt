package io.selfhostr.plimail.core.ui.share

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File

class ShareStoreTest {
    @TempDir
    lateinit var dir: File
    private var now = 1_000L
    private fun store() = ShareStore(dir) { now }

    private fun ShareStore.add(owner: String? = null, outgoing: Outgoing? = null): String {
        val id = newId()
        file(id, "f0").writeText("abc")
        save(SharedItem(id, now, files = listOf(SharedFile("f0", "a.txt", "text/plain", 3)), owner = owner, outgoing = outgoing))
        return id
    }

    @Test
    fun `an item outlives the process, a half made copy does not`() {
        val first = store()
        val id = first.add()
        val half = first.newId()
        first.file(half, "f0").writeText("cut")
        val again = store()
        assertEquals(listOf(id), again.items.value.map { it.id })
        assertEquals("abc", again.file(id, "f0").readText())
        assertFalse(File(dir, half).exists())
        // Said until the user saw it, across restarts.
        assertFalse(first.lost.value)
        assertTrue(again.lost.value)
        assertTrue(store().lost.value)
        again.lostSeen()
        assertFalse(store().lost.value)
        assertEquals(1, store().items.value.size)
    }

    @Test
    fun `a delete takes the copies away and a later change says it is gone`() {
        val store = store()
        val id = store.add()
        store.delete(id)
        assertFalse(File(dir, id).exists())
        assertNull(store.update(id) { it.copy(text = "back") })
        assertTrue(store.items.value.isEmpty())
    }

    @Test
    fun `no name leads out of the folder`() {
        val store = store()
        assertThrows(IllegalArgumentException::class.java) { store.file("../x", "f0") }
        assertThrows(IllegalArgumentException::class.java) { store.file(store.add(), "../item.json") }
        store.delete("..")
        assertTrue(dir.exists())
    }

    @Test
    fun `a session that ends keeps the shares for the same account, to open again`() {
        val store = store()
        val before = store.add()
        store.signedIn("a")
        assertEquals("a", store.item(before)!!.owner)
        assertTrue(store.open(before, "a"))
        assertFalse(store.item(before)!!.toOpen)
        val sending = store.add(owner = "a", outgoing = Outgoing("Léa", "c1"))
        store.signedOut()
        assertEquals(2, store.waiting("a"))
        assertTrue(store.item(before)!!.toOpen)
        assertNotNull(store.item(sending))
        // Another account neither opens nor takes them; the first one finds them again.
        store.signedIn("b")
        assertFalse(store.open(before, "b"))
        assertFalse(store.claim(sending, "b"))
        store.signedOut()
        store.signedIn("a")
        assertTrue(store.open(before, "a"))
    }

    @Test
    fun `a sign-out the user chose deletes that account's shares and files at once`() {
        val store = store()
        val mine = store.add(owner = "a", outgoing = Outgoing("Léa", "c1", waiting = true))
        val other = store.add(owner = "b")
        assertEquals(1, store.waiting("a"))
        store.erase("a")
        assertFalse(File(dir, mine).exists())
        assertEquals(listOf(other), store.items.value.map { it.id })
        assertEquals(0, store.waiting("a"))
        // The session could not be read: nobody can tell whose they are.
        store.erase(null)
        assertTrue(dir.list().orEmpty().isEmpty())
    }

    @Test
    fun `what was shared while nobody could be named goes with that session`() {
        val store = store()
        val mine = store.add(owner = "a")
        store.add()
        store.dropUnowned()
        assertEquals(listOf(mine), store.items.value.map { it.id })
    }

    @Test
    fun `an abandoned entry deletes only what the app never showed`() {
        val store = store()
        val unseen = store.add()
        val seen = store.add()
        store.open(seen, "a")
        store.reopen(listOf(seen))
        store.deleteUnopened(unseen)
        store.deleteUnopened(seen)
        assertEquals(listOf(seen), store.items.value.map { it.id })
    }

    @Test
    fun `the whole store is bounded, copies being made included`() {
        val store = ShareStore(dir, maxBytes = 10) { now }
        val first = store.add()
        val copy = store.newId()
        assertTrue(store.reserve(copy, 7))
        assertFalse(store.reserve(copy, 1))
        store.release(copy, 7)
        store.delete(first)
        assertTrue(store.reserve(copy, 10))
        store.delete(copy)
        // Another account's leftovers make room: the user in front could not delete them.
        val other = store.add(owner = "b")
        val mine = store.add(owner = "a")
        store.signedIn("a")
        assertTrue(store.reserve(store.newId(), 6))
        assertNull(store.item(other))
        assertNotNull(store.item(mine))
        assertFalse(store.reserve(store.newId(), 2))
    }

    @Test
    fun `everything goes after a day, and the ones on their way are told`() {
        val store = store()
        store.add()
        val sending = store.add(owner = "a", outgoing = Outgoing("Léa", "c1"))
        now += ShareStore.LIFE_MS - 1
        assertTrue(store.sweep().isEmpty())
        assertEquals(2, store.items.value.size)
        now += 1
        assertEquals(listOf(sending), store.sweep().map { it.id })
        assertTrue(dir.list().orEmpty().isEmpty())
    }
}

class SharedNamesTest {
    @Test
    fun `a name is only a name`() {
        assertEquals("passwd", SharedNames.clean("../../etc/passwd"))
        assertEquals("b.txt", SharedNames.clean("C:\\a\\b.txt"))
        assertEquals("fichier", SharedNames.clean(".."))
        assertEquals("fichier", SharedNames.clean(null))
        assertEquals("env", SharedNames.clean(".env"))
        // The right-to-left override that shows "exe.jpg" as "gpj.exe".
        assertEquals("photogpj.exe", SharedNames.clean("photo\u202Egpj.exe\n"))
        assertEquals("été \uD83C\uDF89.png", SharedNames.clean("été \uD83C\uDF89.png"))
        assertEquals("a.png", SharedNames.clean("a\uD83C.png"))
        val long = SharedNames.clean("x".repeat(500) + ".pdf")
        assertEquals(SharedNames.MAX_NAME, long.length)
        assertTrue(long.endsWith(".pdf"))
    }

    @Test
    fun `the first bytes decide the type`() {
        val png = byteArrayOf(0x89.toByte(), 'P'.code.toByte(), 'N'.code.toByte(), 'G'.code.toByte(), 0, 0)
        assertEquals("image/png", SharedNames.type(png, "text/plain"))
        assertEquals("application/octet-stream", SharedNames.type("<html>".toByteArray(), "image/png"))
        assertEquals("text/csv", SharedNames.type("a;b".toByteArray(), "Text/CSV; charset=utf-8"))
        assertEquals("application/octet-stream", SharedNames.type("a".toByteArray(), "image/*"))
        assertEquals("application/octet-stream", SharedNames.type(ByteArray(0), "x\r\nEvil: 1"))
    }

    @Test
    fun `only http and https are links`() {
        assertEquals("https://b.ch/x", SharedNames.link(" https://b.ch/x "))
        assertNull(SharedNames.link("javascript:alert(1)"))
        assertNull(SharedNames.link("file:///data/x"))
        assertNull(SharedNames.link("voir https://b.ch"))
        assertNull(SharedNames.link("https://"))
    }
}
