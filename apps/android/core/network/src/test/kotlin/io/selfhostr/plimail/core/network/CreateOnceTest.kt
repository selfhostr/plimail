package io.selfhostr.plimail.core.network

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.IOException
import java.net.SocketTimeoutException
import java.net.UnknownHostException

/** Things named "kind:text" on a server that takes the key of a creation, or ignores it. */
@OptIn(ExperimentalCoroutinesApi::class)
class CreateOnceTest {
    private var takesKeys = true
    private val made = linkedMapOf<String, String>()
    private val byKey = mutableMapOf<String, String>()
    private val gone = mutableSetOf<String>()
    private val sent = mutableListOf<Pair<String, String?>>()
    private var asked = 0
    private var looked = 0

    /** What becomes of the next tries, before the server acts, and after. */
    private val before = ArrayDeque<Exception?>()
    private val after = ArrayDeque<Exception?>()
    private var asking: () -> Unit = {}

    private fun refusal(code: String?, id: String? = null) = ApiException(409, ErrorPayload(error = "x", code = code, id = id))

    private fun act(content: String, key: String?): String {
        sent += content to key
        before.removeFirstOrNull()?.let { throw it }
        val known = key?.takeIf { takesKeys }?.let { byKey[it] }
        val id = when {
            known == null -> "id${sent.size}".also { made[it] = content; if (takesKeys && key != null) byKey[key] = it }
            known in gone -> throw refusal("create_gone")
            made.getValue(known).substringBefore(':') != content.substringBefore(':') -> throw refusal("create_changed")
            made[known] != content -> throw refusal("create_changed", known)
            else -> known
        }
        after.removeFirstOrNull()?.let { throw it }
        return id
    }

    private fun form(times: CreateTimes = CreateTimes()) = CreateOnce<String, String>(
        keys = { asked++; asking(); takesKeys },
        times = times,
        looks = SentWithoutAnswer(times.settleMs) { content -> looked++; made.filterValues { it == content }.keys.toSet() },
        idOf = { it },
        call = ::act,
    )

    private suspend fun CreateOnce<String, String>.fails(content: String): Throwable = runCatching { create(content) }.exceptionOrNull()!!

    private val lost get() = SocketTimeoutException()

    @Test
    fun `with a key, an answer that was lost is asked for again, a little later, and nothing is made twice`() = runTest {
        for (failure in listOf(lost, ApiException(408, null), ApiException(502, null), ApiException(500, ErrorPayload("Failed")))) {
            made.clear()
            sent.clear()
            after += failure
            val start = currentTime
            val created = form().create("a:1")
            assertEquals(Created.Now("id1"), created)
            assertEquals(2, sent.size)
            assertEquals(1, sent.map { it.second }.toSet().size)
            assertEquals(2_000, currentTime - start)
            assertEquals(1, made.size)
        }
        assertEquals(0, looked)
    }

    @Test
    fun `with a key, nothing more is read when all goes well`() = runTest {
        val form = form()
        form.prepare()
        form.create("a:1")
        assertEquals(1, asked)
        assertEquals(0, looked)
    }

    @Test
    fun `busy is asked again, and never taken for a refusal`() = runTest {
        before += refusal("busy")
        assertEquals(Created.Now("id2"), form().create("a:1"))
        val form = form()
        repeat(3) { before += refusal("busy") }
        assertTrue(form.fails("a:2") is StillNoAnswerException)
        assertTrue(form.inDoubt)
    }

    @Test
    fun `after a bounded number of tries it says so, and the next one has the same key`() = runTest {
        val form = form()
        repeat(3) { after += lost }
        assertTrue(form.fails("a:1") is StillNoAnswerException)
        assertEquals(3, sent.size)
        assertEquals(Created.Now("id1"), form.create("a:1"))
        assertEquals(1, sent.map { it.second }.toSet().size)
        assertFalse(form.inDoubt)
    }

    @Test
    fun `without a connection the first try fails at once, and no refusal goes again`() = runTest {
        val form = form()
        for (failure in listOf(UnknownHostException(), ApiException(400, ErrorPayload("Invalid")), refusal(null), ApiException(503, ErrorPayload("off", "caldav_read_only")))) {
            before += failure
            sent.clear()
            assertEquals(failure, form.fails("a:1"))
            assertEquals(1, sent.size)
            assertFalse(form.inDoubt)
        }
    }

    @Test
    fun `a refusal after a try without an answer leaves the doubt and the key`() = runTest {
        val form = form()
        before += listOf(lost, ApiException(400, ErrorPayload("Invalid")))
        assertEquals(400, (form.fails("a:1") as ApiException).status)
        assertTrue(form.inDoubt)
        form.create("a:1")
        assertEquals(1, sent.map { it.second }.toSet().size)
    }

    @Test
    fun `what an earlier try made with another content is handed over, and the next thing has another key`() = runTest {
        val form = form()
        repeat(3) { after += lost }
        form.fails("a:1")
        assertEquals(Created.Before("id1", "a:2", exact = false, tried = listOf("a:1")), form.create("a:2"))
        assertFalse(form.inDoubt)
        assertTrue(form.create("a:2") is Created.Now)
        assertNotEquals(sent.first().second, sent.last().second)
    }

    @Test
    fun `deleted since is said once, then it is made anew`() = runTest {
        val form = form()
        repeat(3) { after += lost }
        form.fails("a:1")
        gone += "id1"
        assertTrue(form.fails("a:1") is CreatedThenDeletedException)
        assertTrue(form.create("a:1") is Created.Now)
        assertNotEquals(sent.first().second, sent.last().second)
    }

    @Test
    fun `a try of another kind that arrived is handed over`() = runTest {
        val form = form()
        repeat(3) { after += lost }
        form.fails("a:1")
        assertEquals(Created.Before("id1", "a:1", exact = false, tried = listOf("a:1")), form.create("b:1"))
        assertEquals(listOf("a:1"), made.values.toList())
    }

    @Test
    fun `a server that refuses its own new keys is not asked for ever`() = runTest {
        before += refusal("create_changed")
        assertEquals(409, (form().fails("a:1") as ApiException).status)
        assertEquals(1, sent.size)
    }

    @Test
    fun `a server without the key gets none, and an earlier try is looked for`() = runTest {
        takesKeys = false
        val form = form()
        form.prepare()
        after += lost
        assertTrue(form.fails("a:1") is SocketTimeoutException)
        assertEquals(1, sent.size)
        assertEquals(Created.Before("id1", "a:1", exact = true, tried = listOf("a:1")), form.create("a:1"))
        assertNull(sent.single().second)
        assertEquals(1, asked)
    }

    @Test
    fun `an answer that does not say it counts as no, none at all sends nothing`() = runTest {
        asking = { throw ApiException(500, null) }
        form().create("a:1")
        assertNull(sent.single().second)
        sent.clear()
        asking = { throw IOException() }
        val form = form()
        form.prepare()
        assertTrue(form.fails("a:1") is IOException)
        assertTrue(sent.isEmpty())
        asking = {}
        form.create("a:1")
        assertEquals(1, sent.count { it.second != null })
    }

    @Test
    fun `a server updated while the form is open does not make the app believe in a key it never had`() = runTest {
        takesKeys = false
        val form = form()
        form.prepare()
        after += lost
        form.fails("a:1")
        takesKeys = true
        assertTrue(form.create("a:1") is Created.Before)
        assertEquals(1, made.size)
    }

    @Test
    fun `a server replaced by an older one is not sent the same again on the strength of the key`() = runTest {
        val form = form()
        form.prepare()
        // The one that gets the first try is the older one already.
        after += lost
        takesKeys = false
        assertTrue(form.fails("a:1") is CannotTellException)
        assertEquals(1, sent.size)
        // Back again: it has still not seen the key.
        takesKeys = true
        form.create("a:1")
        assertNull(sent.last().second)
    }

    @Test
    fun `a try that did not arrive on the older server is sent there, after the wait`() = runTest {
        val form = form()
        form.prepare()
        before += lost
        takesKeys = false
        assertTrue(form.create("a:1") is Created.Now)
        assertEquals(1, made.size)
        assertTrue(currentTime >= 8_000)
    }

    @Test
    fun `a server that cannot be asked is sent nothing again`() = runTest {
        val form = form()
        form.prepare()
        after += lost
        asking = { throw IOException() }
        assertTrue(form.fails("a:1") is StillNoAnswerException)
        assertEquals(1, sent.size)
        asking = {}
        assertEquals(Created.Now("id1"), form.create("a:1"))
    }

    private fun notFound() = ApiException(404, ErrorPayload("Not found"))

    /** Acts on what is there; a 404 when nothing has this [id]. */
    private suspend fun CreateOnce<String, String>.touch(id: String, moved: (String) -> Unit = {}): String? =
        onMade(id, moved) { if (it in made && it !in gone) it else throw notFound() }

    @Test
    fun `an id that changed is asked of the key, and used once`() = runTest {
        val form = form()
        form.create("a:1")
        made["new"] = made.remove("id1")!!
        byKey.replaceAll { _, _ -> "new" }
        val told = mutableListOf<String>()
        assertEquals("new", form.touch("id1", told::add))
        assertEquals(listOf("new"), told)
        // Changed since: the server says it with a refusal.
        made["new"] = "a:2"
        assertEquals("new", form.touch("id1"))
        assertEquals(1, sent.map { it.second }.toSet().size)
        assertEquals(1, made.size)
        // Not found there either: no third time.
        var acts = 0
        val refused = runCatching { form.onMade<String>("id1", {}) { acts++; throw notFound() } }.exceptionOrNull()
        assertEquals(404 to 2, (refused as ApiException).status to acts)
    }

    @Test
    fun `gone is told apart from a server that cannot say, and any other refusal asks nothing`() = runTest {
        val form = form()
        form.create("a:1")
        val refused = runCatching { form.onMade<String>("id1", {}) { throw ApiException(403, ErrorPayload("x")) } }.exceptionOrNull()
        assertEquals(403, (refused as ApiException).status)
        assertEquals(1, sent.size)
        gone += "id1"
        assertNull(form.touch("id1"))
        assertEquals(2, sent.size)
        takesKeys = false
        assertTrue(runCatching { form.touch("id1") }.exceptionOrNull() is CannotTellException)
        assertEquals(2, sent.size)
        assertTrue(form.mayBeThere)
    }

    @Test
    fun `the question goes again a few times, then stays open`() = runTest {
        val form = form()
        form.create("a:1")
        repeat(3) { after += lost }
        assertTrue(runCatching { form.touch("old") }.exceptionOrNull() is StillNoAnswerException)
        assertEquals("id1", form.touch("old"))
        assertEquals(1, sent.map { it.second }.toSet().size)
        assertEquals(1, made.size)
    }

    @Test
    fun `made anew after a delete, a try that never left goes again, and a refusal does not`() = runTest {
        val form = form()
        repeat(2) { before += UnknownHostException() }
        assertTrue(form.createAnew("a:1") is Created.Now)
        assertEquals(7_000, currentTime)
        assertEquals(1, sent.map { it.second }.toSet().size)
        repeat(3) { before += UnknownHostException() }
        assertTrue(runCatching { form.createAnew("a:2") }.exceptionOrNull() is UnknownHostException)
        assertFalse(form.mayBeThere)
        sent.clear()
        before += ApiException(400, ErrorPayload("x", "color_unavailable"))
        assertEquals(400, (runCatching { form.createAnew("a:2") }.exceptionOrNull() as ApiException).status)
        assertEquals(1, sent.size)
    }

    @Test
    fun `what an earlier process sent goes again with its key, and what the key made is found by it`() = runTest {
        val now = System.currentTimeMillis()
        val first = CreateKey("k1", now)
        repeat(3) { after += lost }
        val before = form()
        before.resume(EarlierTries(first, emptyList()))
        assertTrue(before.fails("a:1") is StillNoAnswerException)
        val next = form()
        next.resume(EarlierTries(first, listOf("a:1")))
        assertTrue(next.mayBeThere)
        assertEquals(Created.Now("id1"), next.create("a:1"))
        assertEquals(setOf<String?>("k1"), sent.map { it.second }.toSet())
        assertEquals(1, made.size)
    }

    @Test
    fun `a key the server may have forgotten is not used, and its lost creation is a doubt first`() = runTest {
        val form = form()
        form.resume(EarlierTries(CreateKey("old", System.currentTimeMillis() - CreateKey.LIFE_MS - 1), listOf("a:1")))
        made["there"] = "a:1"
        assertTrue(form.fails("a:1") is CannotTellException)
        assertTrue(sent.isEmpty())
        // Said once, the person has decided.
        assertEquals(Created.Now("id1"), form.create("a:1"))
        assertNotEquals("old", sent.single().second)
    }
}
