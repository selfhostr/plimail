package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.CreateKey
import io.selfhostr.plimail.core.network.CreateTimes
import io.selfhostr.plimail.core.network.ErrorPayload
import io.selfhostr.plimail.core.testing.MockServer
import io.selfhostr.plimail.core.testing.TestNetwork
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.io.IOException
import java.net.UnknownHostException
import java.time.Clock

/** The moves an earlier process left on the disk, each time read by new objects. */
@Timeout(30)
class MoveResumerTest {
    @TempDir
    lateinit var dir: File

    private val mock = MockServer()
    private var time = 1_000_000_000_000L
    private var takesKeys = true
    private val scopes = mutableListOf<CoroutineScope>()

    /** What the server holds, by id; and what each key made. */
    private val things = mutableMapOf("old" to JsonPrimitive("old content") as JsonElement)
    private val made = mutableMapOf("key-of-old" to ("old" to JsonPrimitive("old content") as JsonElement))
    private val reads = mutableListOf<String>()
    private val creates = mutableListOf<Pair<JsonElement, String>>()
    private var reading: suspend () -> Unit = {}
    private var creating: suspend () -> Unit = {}
    private var completing: suspend () -> Unit = {}

    @AfterEach
    fun close() {
        scopes.forEach { it.cancel() }
        mock.close()
    }

    /** One start of the app. */
    private inner class Process(person: String? = "alice", server: String = "https://mail.example.org/", locked: Boolean = false, val files: MoveFiles = DiskMoveFiles(dir)) : MoveHandler {
        val sessions = SessionRepository(InMemorySessionStore(), mock.current).apply { if (person != null) signedIn(StoredSession(server, "t", "d", person)) }
        val kept = KeptMoves(files, { sessions.state.value.shareOwner }, { time })
        val prefs = InMemoryLockPrefs().apply {
            hasPin = locked
            this.locked = locked
            autoLockMinutes = 5
        }
        val lock = AppLock(prefs, sessions, mock.api<AuthApi>(), Clock.systemUTC(), moves = kept).apply { onForeground() }
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined).also { scopes += it }
        val resumer = MoveResumer(kept, sessions, lock, { takesKeys }, CreateTimes(0, emptyList()), setOf(this), scope)
        val told = mutableListOf<MoveEnd?>()
        val over = mutableListOf<Boolean>()

        override val kind get() = MoveKind.Event

        override suspend fun read(original: MoveOriginal) {
            reads += original.id
            reading()
            if (original.id !in things) throw ApiException(404, ErrorPayload("Event not found"))
        }

        override suspend fun create(content: JsonElement, key: String, again: Boolean): String {
            if (!again) creates += content to key
            val before = made[key]
            if (before != null) {
                val (id, first) = before
                if (id !in things) throw ApiException(409, ErrorPayload("x", "create_gone"))
                if (first != content) throw ApiException(409, ErrorPayload("x", "create_changed", id = id))
                return id
            }
            creating()
            val id = "new-${things.size}"
            things[id] = content
            made[key] = id to content
            return id
        }

        override suspend fun complete(content: JsonElement, id: String) = completing()

        override fun tell(move: KeptMove) {
            told += move.end
        }

        override fun over(move: String, made: Boolean) {
            over += made
        }

        suspend fun resume() = resumer.resume().join()
    }

    private fun record(id: String = "m1", change: (KeptMove) -> KeptMove = { it }) = runBlocking {
        val before = Process()
        assertTrue(before.kept.hold(id))
        val move = change(
            KeptMove(
                id, before.sessions.state.value.shareOwner!!, MoveKind.Event, "Lunch", time,
                MoveOriginal("old", key = CreateKey("key-of-old", time), content = JsonPrimitive("old content")), JsonPrimitive("new content"), CreateKey("key-of-new", time),
            ),
        )
        assertTrue(before.kept.put(move))
    }

    private fun left() = dir.walk().filter { it.isFile }.count()

    @Test
    fun `killed after the delete, it is made once, with its key`() = runBlocking {
        record()
        things.clear()
        val app = Process()
        app.resume()
        assertEquals(listOf(JsonPrimitive("new content") to "key-of-new"), creates.toList())
        assertEquals(listOf(true), app.over)
        assertEquals(0, left())
        Process().resume()
        assertEquals(1, things.size)
    }

    @Test
    fun `killed after the creation, its lost answer makes no second one`() = runBlocking {
        record { it.copy(step = MoveStep.Deleted, tried = listOf(it.content)) }
        things.clear()
        things["new-0"] = JsonPrimitive("new content")
        made["key-of-new"] = "new-0" to JsonPrimitive("new content")
        Process().resume()
        assertEquals(setOf("new-0"), things.keys)
        assertEquals(listOf("key-of-new"), creates.map { it.second })
        assertTrue(reads.isEmpty())
        assertEquals(0, left())
    }

    @Test
    fun `killed before the delete got there, nothing is deleted nor made, and it is said until it is closed`() = runBlocking {
        record()
        val app = Process()
        app.resume()
        assertEquals(listOf<MoveEnd?>(MoveEnd.Untouched), app.told)
        assertTrue(creates.isEmpty())
        assertEquals(setOf("old"), things.keys)
        // A sign-out loses nothing by it.
        assertEquals(emptyList<KeptMove>(), app.resumer.finish())
        // Told, it is read again each time; without an answer, the last one stands.
        reading = { throw UnknownHostException("off") }
        val offline = Process()
        offline.resume()
        assertEquals(listOf<MoveEnd?>(MoveEnd.Untouched), offline.told)
        reading = {}
        // Gone since: said as such, and not made by itself, now or later.
        things.clear()
        val next = Process()
        repeat(2) { next.resume() }
        assertEquals(listOf<MoveEnd?>(MoveEnd.Removed, MoveEnd.Removed), next.told)
        assertTrue(creates.isEmpty())
        next.resumer.discard("m1")
        assertEquals(0, left())
    }

    @Test
    fun `the notice of an original still there, closed, looks a last time`() = runBlocking {
        record()
        val app = Process()
        app.resume()
        things.clear()
        app.resumer.discard("m1")
        assertEquals(MoveEnd.Removed, app.told.last())
        assertEquals(1, left())
        assertTrue(creates.isEmpty())
        things["old"] = JsonPrimitive("old content")
        record("m2")
        app.resume()
        app.resumer.discard("m2")
        assertEquals(1, left())
        assertEquals(listOf("m1"), app.kept.all().map { it.id })
    }

    @Test
    fun `a refusal is tried again only when the person asks, before a sign-out`() = runBlocking {
        record { it.copy(step = MoveStep.Deleted) }
        things.clear()
        creating = { throw ApiException(400, ErrorPayload("Invalid dates")) }
        val app = Process()
        assertEquals(1, app.resumer.finish().size)
        creating = {}
        assertEquals(1, app.resumer.finish().size)
        assertEquals(1, creates.size)
        assertEquals(0, app.resumer.finish(retry = true).size)
        assertEquals(1, things.size)
    }

    @Test
    fun `a new connection goes on with it, and a form just left says that it is under way`() = runBlocking {
        record { it.copy(step = MoveStep.Deleted) }
        things.clear()
        creating = { throw UnknownHostException("off") }
        val app = Process()
        val network = TestNetwork(online = false)
        val resumer = MoveResumer(app.kept, app.sessions, app.lock, { true }, CreateTimes(0, emptyList()), setOf(app), app.scope, network)
        resumer.follow(app.scope)
        resumer.onScreen(true)
        resumer.resume().join()
        assertTrue(app.told.isEmpty())
        assertTrue(app.kept.hold("m1"))
        app.kept.release("m1")
        suspend fun eventually(done: () -> Boolean) = withTimeout(5_000) { while (!done()) delay(10) }
        eventually { app.told.isNotEmpty() }
        resumer.resume().join()
        assertEquals(listOf<MoveEnd?>(null), app.told)
        creating = {}
        network.online.value = true
        eventually { left() == 0 }
        assertEquals(1, things.size)
    }

    @Test
    fun `an original a sync gave another id is still there`() = runBlocking {
        record()
        things.clear()
        things["moved"] = JsonPrimitive("old content")
        made["key-of-old"] = "moved" to JsonPrimitive("old content")
        val app = Process()
        app.resume()
        assertEquals(listOf<MoveEnd?>(MoveEnd.Untouched), app.told)
        assertTrue(creates.isEmpty())
    }

    @Test
    fun `a 404 that no key explains, before the answer to the delete, makes nothing by itself`() = runBlocking {
        record { it.copy(original = MoveOriginal("old")) }
        things.clear()
        val app = Process()
        app.resume()
        assertEquals(listOf<MoveEnd?>(MoveEnd.Removed), app.told)
        assertTrue(creates.isEmpty())
    }

    @Test
    fun `without an answer nothing is concluded, and the next time ends it`() = runBlocking {
        record()
        things.clear()
        val failures = listOf(
            UnknownHostException("off"), IOException("cut"), ApiException(500, null), ApiException(502, null), ApiException(503, ErrorPayload("x", "server_busy")),
            ApiException(401, null), ApiException(409, ErrorPayload("x", "busy")), ApiException(429, null),
        )
        for (failure in failures) {
            record()
            val app = Process()
            reading = { throw failure }
            app.resume()
            assertTrue(creates.isEmpty(), "$failure")
            reading = {}
            creating = { throw failure }
            app.resume()
            creating = {}
            assertEquals(emptyList<MoveEnd?>(), app.told, "$failure")
            assertEquals(1, left(), "$failure")
            creates.clear()
        }
        completing = { throw IOException("cut") }
        Process().resume()
        assertEquals(1, left())
        completing = {}
        Process().resume()
        assertEquals(1, things.size)
        assertEquals(setOf("key-of-new"), creates.map { it.second }.toSet())
        assertEquals(0, left())
    }

    @Test
    fun `where a creation is not safe, the person is told and nothing is sent`() = runBlocking {
        things.clear()
        fun check(end: MoveEnd, sent: Int, change: (KeptMove) -> KeptMove = { it }) = runBlocking {
            creates.clear()
            record(change = change)
            val app = Process()
            app.resume()
            assertEquals(listOf<MoveEnd?>(end), app.told)
            assertEquals(sent, creates.size)
            // Nor by itself later.
            val next = Process()
            next.resume()
            assertEquals(listOf<MoveEnd?>(end), next.told)
            assertEquals(sent, creates.size)
            assertEquals(1, next.resumer.finish().size)
        }
        val gone = { it: KeptMove -> it.copy(step = MoveStep.Deleted) }
        val old = { it: KeptMove -> gone(it).copy(key = CreateKey("key-of-new", time - CreateKey.LIFE_MS - 1)) }
        check(MoveEnd.Removed, 0, old)
        check(MoveEnd.Unsure, 0) { old(it).copy(tried = listOf(it.content)) }
        check(MoveEnd.Removed, 0) { gone(it).copy(key = null) }
        takesKeys = false
        check(MoveEnd.Removed, 0, gone)
        takesKeys = true
        creating = { throw ApiException(400, ErrorPayload("Invalid dates")) }
        check(MoveEnd.Removed, 1, gone)
        check(MoveEnd.Unsure, 1) { gone(it).copy(tried = listOf(it.content)) }
        made["key-of-new"] = "deleted since" to JsonPrimitive("new content")
        check(MoveEnd.Removed, 1, gone)
        things["there"] = JsonPrimitive("something else")
        made["key-of-new"] = "there" to JsonPrimitive("something else")
        check(MoveEnd.Unsure, 1, gone)
    }

    @Test
    fun `somebody else, or the same name on another server, neither sends nor sees it, and erases it unread`() = runBlocking {
        for (other in listOf({ Process("bob") }, { Process("alice", "https://other.example.org/") })) {
            record()
            things.clear()
            val app = other()
            app.resume()
            assertEquals(emptyList<KeptMove>(), app.kept.all())
            app.kept.signedIn(app.sessions.state.value.shareOwner!!)
            assertEquals(0, left())
            Process().resume()
            assertTrue(creates.isEmpty() && reads.isEmpty() && app.told.isEmpty())
        }
    }

    @Test
    fun `a session refused in between keeps it for the same person`() = runBlocking {
        record()
        things.clear()
        val app = Process()
        val there = CompletableDeferred<Unit>()
        reading = {
            there.complete(Unit)
            awaitCancellation()
        }
        val pass = app.resumer.resume()
        there.await()
        mock.current.onInvalidToken?.invoke("t")
        app.kept.leave()
        app.resumer.forget()
        pass.join()
        assertNull(app.sessions.session)
        app.resume()
        assertEquals(1, left())
        assertTrue(creates.isEmpty())
        reading = {}
        Process().resume()
        assertEquals(1, creates.size)
        assertEquals(0, left())
    }

    @Test
    fun `signed out anyway, it is erased and a late write brings nothing back`() = runBlocking {
        record()
        things.clear()
        val app = Process()
        creating = { throw UnknownHostException("off") }
        assertEquals(listOf("Lunch"), app.resumer.finish().map { it.title })
        assertTrue(app.kept.hold("m1"))
        val move = app.kept.read("m1")!!
        app.lock.leave { }
        assertEquals(0, left())
        assertFalse(app.kept.put(move))
        assertEquals(0, left())
    }

    @Test
    fun `a sign-out killed on the way is finished with it`() {
        record()
        val app = Process()
        app.prefs.signingOut = true
        AppLock(app.prefs, app.sessions, mock.api<AuthApi>(), Clock.systemUTC(), moves = app.kept).onForeground()
        assertEquals(0, left())
    }

    @Test
    fun `a sign-out ends what it can first, and waits for no longer than it says`() = runBlocking {
        record()
        things.clear()
        assertEquals(emptyList<KeptMove>(), Process().resumer.finish())
        assertEquals(1, things.size)
        record("m2") { it.copy(key = CreateKey("key-2", time), step = MoveStep.Deleted) }
        creating = { awaitCancellation() }
        val start = System.nanoTime()
        assertEquals(1, Process().resumer.finish(200).size)
        assertTrue(System.nanoTime() - start < 3_000_000_000)
    }

    @Test
    fun `locked, nothing is read out nor sent before the unlock, nor out of sight`() = runBlocking {
        record()
        things.clear()
        val app = Process(locked = true)
        app.prefs.biometric = true
        app.prefs.biometricWeak = true
        app.resumer.follow(app.scope)
        app.resumer.onScreen(true)
        app.resume()
        assertTrue(app.lock.locked.value)
        assertTrue(reads.isEmpty() && creates.isEmpty() && app.told.isEmpty())
        assertEquals(1, app.kept.countAtStake())
        app.resumer.onScreen(false)
        assertTrue(app.lock.unlockWithBiometric(null))
        assertTrue(reads.isEmpty())
        app.resumer.onScreen(true)
        app.resume()
        assertEquals(1, creates.size)
    }

    @Test
    fun `a move this process is still at is left alone, then goes on once let go`() = runBlocking {
        record()
        things.clear()
        val app = Process()
        app.resumer.follow(app.scope)
        app.resumer.onScreen(true)
        app.resume()
        creates.clear()
        things.clear()
        made -= "key-of-new"
        assertTrue(app.kept.hold("m2"))
        assertTrue(app.kept.put(KeptMove("m2", app.sessions.state.value.shareOwner!!, MoveKind.Event, "", time, MoveOriginal("old"), JsonPrimitive("x"), CreateKey("key-2", time), MoveStep.Deleted)))
        app.resume()
        assertTrue(creates.isEmpty())
        assertNull(app.resumer.open("m2"))
        app.kept.release("m2")
        app.resume()
        val end = System.currentTimeMillis() + 5_000
        while (left() > 0 && System.currentTimeMillis() < end) Thread.sleep(10)
        assertEquals(listOf("key-2"), creates.map { it.second })
    }

    @Test
    fun `a damaged record, or one of a later version, stops nothing`() = runBlocking {
        record()
        val folder = dir.listFiles()!!.single()
        val text = File(folder, "m1.json").readText()
        File(folder, "bad.json").writeText(text.take(40))
        File(folder, "empty.json").writeText("")
        File(folder, "later.json").writeText(text.replace("\"m1\"", "\"later\"").replace("\"format\":1", "\"format\":2"))
        File(folder, "half.part").writeText(text)
        things.clear()
        val app = Process()
        assertEquals(1, app.kept.countAtStake())
        app.resume()
        assertEquals(1, creates.size)
        assertFalse(File(folder, "m1.json").exists())
        assertTrue(File(folder, "later.json").exists())
        app.lock.leave { }
        assertEquals(0, left())
    }

    @Test
    fun `an identifier or a content never reaches a log`() = runBlocking {
        record()
        val move = Process().kept.all().single()
        assertFalse("Lunch" in "$move" || "content\"" in "$move" || "alice" in "$move")
        assertNotNull(move)
        Unit
    }

    @Test
    fun `a disk that takes nothing says so`() = runBlocking {
        val file = File(dir, "taken").apply { writeText("x") }
        val app = Process(files = DiskMoveFiles(file))
        val held = HeldMove(app.kept, MoveKind.Event, JsonElement.serializer()) { "t" }
        val failure = runCatching { held.begin("old", null, null, JsonPrimitive("x"), null) }.exceptionOrNull()
        assertTrue(failure is MoveNotKeptException, "$failure")
        assertNull(held.id)
    }
}
