package io.selfhostr.plimail.core.push

import io.selfhostr.plimail.core.testing.TestNetwork
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import io.selfhostr.plimail.api.endpoints.PushApi
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import java.util.concurrent.CopyOnWriteArrayList

class FakeFcm(override val available: Boolean = true, var current: String = "fcm-1") : FcmTokens {
    var deleted = 0

    override suspend fun token() = current

    override suspend fun delete() {
        deleted++
    }
}

/** Both the instance and the relay on one MockWebServer, answered by method and path, every request kept. */
class PushRoutes(mock: MockServer) {
    private val answers = mutableMapOf<String, Pair<Int, String>>()
    val requests = CopyOnWriteArrayList<RecordedRequest>()
    val bodies = CopyOnWriteArrayList<String>()

    init {
        mock.server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                bodies += request.body.readUtf8()
                val key = "${request.method} ${request.requestUrl!!.encodedPath}"
                val (status, body) = synchronized(answers) { answers[key] } ?: (500 to """{"error":"no route $key"}""")
                return MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)
            }
        }
    }

    fun on(route: String, status: Int, body: String) = synchronized(answers) { answers[route] = status to body }

    val asked: List<String> get() = requests.map { "${it.method} ${it.requestUrl!!.encodedPath}" }

    fun body(route: String): JsonObject =
        Json.parseToJsonElement(bodies[asked.lastIndexOf(route)]).jsonObject
}

private const val VAPID = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"

fun device(id: String, previews: Boolean = false) = """
    {"device":{"id":"$id","platform":"android","deviceTokenId":"d1","appVersion":"0.1.0","locale":"fr-CH",
     "previews":$previews,"createdAt":"2026-12-04T10:00:00.000Z","updatedAt":"2026-12-04T10:00:00.000Z","lastPushAt":null}}
""".trimIndent()

private const val HOUR = 3_600_000L
private const val DAY = 24 * HOUR

class MovingClock(var now: Long = 1_798_000_000_000) : Clock() {
    override fun millis() = now
    override fun instant(): Instant = Instant.ofEpochMilli(now)
    override fun getZone(): ZoneId = ZoneOffset.UTC
    override fun withZone(zone: ZoneId?) = this
}

class PushRegistrarTest {
    private val mock = MockServer(token = "plmd_t")
    private val routes = PushRoutes(mock)
    private val relayUrl = mock.server.url("/").toString().trimEnd('/')
    private val store = InMemoryPushStore()
    private val fcm = FakeFcm()
    private val clock = MovingClock()
    private val network = TestNetwork()
    private val registrar = phone("0.1.0")

    private fun phone(version: String) =
        PushRegistrar(mock.api<PushApi>(), mock.api<PushDeviceApi>(), PushRelayClient(), store, fcm, mock.current, PushAppInfo(version, "fr-CH"), clock, network)

    @AfterEach
    fun close() = mock.close()

    private fun serverReady() {
        routes.on("GET /api/push/config", 200, """{"vapidPublicKey":"$VAPID","relayUrl":"$relayUrl"}""")
        routes.on("POST /register", 201, """{"endpoint":"$relayUrl/push/rt-1","token":"rt-1"}""")
        routes.on("POST /api/push/devices", 200, device("i-1"))
        routes.on("DELETE /api/push/devices/i-1", 200, """{"ok":true}""")
        routes.on("DELETE /register/rt-1", 204, "")
        holds("i-1")
    }

    @Test
    fun `turning push on registers with the relay, then with the instance, and keeps the result`() = runTest {
        serverReady()
        registrar.enable(previews = true)

        assertEquals(listOf("GET /api/push/config", "POST /register", "POST /api/push/devices"), routes.asked)
        val relay = routes.body("POST /register")
        assertEquals("fcm", relay["platform"]!!.jsonPrimitive.content)
        assertEquals("fcm-1", relay["deviceToken"]!!.jsonPrimitive.content)
        assertEquals(VAPID, relay["applicationServerKey"]!!.jsonPrimitive.content)
        // The FCM token never goes to the instance, nor the bearer token to the relay.
        assertNull(routes.requests[1].getHeader("Authorization"))
        assertEquals("Bearer plmd_t", routes.requests[2].getHeader("Authorization"))
        val body = routes.body("POST /api/push/devices")
        assertFalse("fcm-1" in body.toString())
        assertEquals("android", body["platform"]!!.jsonPrimitive.content)
        assertEquals("$relayUrl/push/rt-1", body["endpoint"]!!.jsonPrimitive.content)
        val state = store.state!!
        assertEquals(state.publicKey, body["keys"]!!.jsonObject["p256dh"]!!.jsonPrimitive.content)
        assertEquals(state.auth, body["keys"]!!.jsonObject["auth"]!!.jsonPrimitive.content)
        assertEquals("0.1.0", body["appVersion"]!!.jsonPrimitive.content)
        assertEquals("fr-CH", body["locale"]!!.jsonPrimitive.content)
        assertTrue(body["previews"]!!.jsonPrimitive.boolean)
        // The install says what it can show, or the instance never pushes it: reminders and chat messages.
        assertEquals(listOf("calendar_reminder", "chat", "chat_read"), body["features"]!!.jsonArray.map { it.jsonPrimitive.content })

        assertTrue(state.enabled)
        assertEquals(PushRegistration(mock.current.url.toString(), "fcm-1", relayUrl, "rt-1", "i-1", true, listOf("calendar_reminder", "chat", "chat_read"), VAPID, clock.now), state.registration)
        assertNotNull(registrar.decryptionKeys())
    }

    @Test
    fun `a server without relay leaves push off and the relay untouched`() = runTest {
        routes.on("GET /api/push/config", 200, """{"vapidPublicKey":"$VAPID","relayUrl":null}""")
        assertThrows<PushNotConfiguredException> { registrar.enable(previews = false) }
        assertEquals(listOf("GET /api/push/config"), routes.asked)
        assertTrue(store.state?.enabled != true)
        assertNull(registrar.decryptionKeys())
    }

    @Test
    fun `an instance that refuses the install drops the new relay entry`() = runTest {
        serverReady()
        routes.on("POST /api/push/devices", 409, """{"error":"Too many devices registered: remove one first."}""")
        val e = assertThrows<ApiException> { registrar.enable(previews = false) }
        assertEquals(409, e.status)
        assertEquals("DELETE /register/rt-1", routes.asked.last())
        assertEquals("fcm-1", routes.body("DELETE /register/rt-1")["deviceToken"]!!.jsonPrimitive.content)
        assertTrue(store.state?.enabled != true)
    }

    @Test
    fun `a new FCM token registers again and drops the old install and relay entry`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        routes.on("POST /register", 201, """{"endpoint":"$relayUrl/push/rt-2","token":"rt-2"}""")
        routes.on("POST /api/push/devices", 200, device("i-2"))

        registrar.onNewToken("fcm-2")

        assertEquals(
            listOf(check, "GET /api/push/config", "POST /register", "POST /api/push/devices", "DELETE /api/push/devices/i-1", "DELETE /register/rt-1"),
            routes.asked.drop(3),
        )
        assertEquals("fcm-2", routes.body("POST /register")["deviceToken"]!!.jsonPrimitive.content)
        assertEquals("fcm-1", routes.body("DELETE /register/rt-1")["deviceToken"]!!.jsonPrimitive.content)
        assertEquals("i-2", store.state!!.registration!!.installId)
        assertEquals("fcm-2", store.state!!.registration!!.fcmToken)
    }

    @Test
    fun `at start, nothing on the network while the token is the same, a registration when it changed`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        registrar.refresh()
        assertEquals(3, routes.requests.size)

        fcm.current = "fcm-2"
        routes.on("POST /register", 201, """{"endpoint":"$relayUrl/push/rt-2","token":"rt-2"}""")
        registrar.refresh()
        assertEquals("fcm-2", store.state!!.registration!!.fcmToken)
    }

    @Test
    fun `every registration sends the features, and one made without them is made again at start`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        // A registration of an earlier version of the app, without features: the instance would push no reminder.
        store.state = store.state!!.copy(registration = store.state!!.registration!!.copy(features = emptyList()))
        registrar.refresh()
        assertEquals(2, routes.asked.count { it == "POST /api/push/devices" })
        val body = routes.body("POST /api/push/devices")
        assertEquals(listOf("calendar_reminder", "chat", "chat_read"), body["features"]!!.jsonArray.map { it.jsonPrimitive.content })
        assertEquals(listOf("calendar_reminder", "chat", "chat_read"), store.state!!.registration!!.features)
        // Then nothing more.
        registrar.refresh()
        assertEquals(2, routes.asked.count { it == "POST /api/push/devices" })

        registrar.setPreview(NotificationPreview.Full)
        assertEquals(listOf("calendar_reminder", "chat", "chat_read"), routes.body("POST /api/push/devices")["features"]!!.jsonArray.map { it.jsonPrimitive.content })
    }

    @Test
    fun `push off or signed out, no registration at start or on a new token`() = runTest {
        serverReady()
        registrar.refresh()
        registrar.onNewToken("fcm-9")
        store.state = PushState.fresh().copy(enabled = true)
        mock.current.clear()
        registrar.refresh()
        registrar.onNewToken("fcm-9")
        assertTrue(routes.requests.isEmpty())
    }

    @Test
    fun `turning push off unregisters from the instance then the relay`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        registrar.disable()
        assertEquals(listOf("DELETE /api/push/devices/i-1", "DELETE /register/rt-1"), routes.asked.drop(3))
        assertFalse(store.state!!.enabled)
        assertNull(store.state!!.registration)
        assertNull(registrar.decryptionKeys())
        assertEquals(1, fcm.deleted)
    }

    @Test
    fun `turning push off fails, and stays on, when the instance cannot be told`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        routes.on("DELETE /api/push/devices/i-1", 500, """{"error":"boom"}""")
        assertThrows<ApiException> { registrar.disable() }
        assertTrue(store.state!!.enabled)
        assertNotNull(store.state!!.registration)
    }

    @Test
    fun `sign-out unregisters everywhere and forgets the keys, even when the instance fails`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        routes.on("DELETE /api/push/devices/i-1", 500, """{"error":"boom"}""")
        registrar.signOut()
        assertEquals(listOf("DELETE /api/push/devices/i-1", "DELETE /register/rt-1"), routes.asked.drop(3))
        assertNull(store.state)
        assertEquals(1, fcm.deleted)
    }

    @Test
    fun `a dead token, the relay entry and the keys go, the instance is not asked`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        mock.current.clear()
        registrar.forget()
        assertEquals(listOf("DELETE /register/rt-1"), routes.asked.drop(3))
        assertNull(store.state)
    }

    @Test
    fun `previews changed while on, registered again with them`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        routes.on("POST /api/push/devices", 200, device("i-1", previews = true))
        registrar.setPreviews(true)
        assertTrue(routes.body("POST /api/push/devices")["previews"]!!.jsonPrimitive.boolean)
        assertTrue(store.state!!.registration!!.previews)
        // Same endpoint: nothing to drop.
        assertFalse(routes.asked.any { it.startsWith("DELETE") })
    }

    @Test
    fun `Expéditeur seulement asks the server for previews, Aucun registers again without them`() = runTest {
        serverReady()
        registrar.enable(previews = true)
        val asked = routes.asked.size
        registrar.setPreview(NotificationPreview.Sender)
        // The server already sends previews: only this phone's choice moves.
        assertEquals(asked, routes.asked.size)
        assertEquals(NotificationPreview.Sender, registrar.preview())
        routes.on("POST /api/push/devices", 200, device("i-1", previews = false))
        registrar.setPreview(NotificationPreview.Hidden)
        assertFalse(routes.body("POST /api/push/devices")["previews"]!!.jsonPrimitive.boolean)
        assertEquals(NotificationPreview.Hidden, registrar.choice().preview)
    }

    @Test
    fun `the locale tag keeps language and region only`() {
        assertEquals("fr-CH", PushAppInfo.localeTag(java.util.Locale.forLanguageTag("fr-CH-u-fw-mon")))
        assertEquals("de", PushAppInfo.localeTag(java.util.Locale.GERMAN))
        assertEquals("fr", PushAppInfo.localeTag(java.util.Locale.ROOT))
    }

    @Test
    fun `the keys are gone before the relay is asked, and go even when they cannot be read`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        val kept = store.state
        val order = mutableListOf<String>()
        val watched = object : PushStore {
            override fun read() = kept
            override fun write(state: PushState) = Unit
            override fun clear() {
                order += "clear after ${routes.asked.count { it.startsWith("DELETE") }} DELETE"
            }
        }
        fun registrar(store: PushStore) =
            PushRegistrar(mock.api<PushApi>(), mock.api<PushDeviceApi>(), PushRelayClient(), store, fcm, mock.current, PushAppInfo("0.1.0", "fr-CH"))
        registrar(watched).forget()
        assertEquals("clear after 0 DELETE", order.first())
        order.clear()
        registrar(object : PushStore by watched {
            override fun read(): PushState? = throw PushStoreUnavailableException(IllegalStateException())
        }).forget()
        assertTrue(order.isNotEmpty())
    }

    @Test
    fun `the phone's own reminders are hidden by a choice, not by the lack of one`() {
        assertFalse(registrar.hidesContent())
        store.state = PushState.fresh().copy(previews = false)
        assertTrue(registrar.hidesContent())
        store.state = PushState.fresh().copy(previews = true, senderOnly = true)
        assertFalse(registrar.hidesContent())
    }

    // ---- Kept alive ------------------------------------------------------------------------------------------------

    private val check = "GET /api/push/devices"

    /** What the instance holds; [keys]: a server that also says its key and relay. */
    private fun holds(vararg ids: String, lastPush: Long? = null, keys: String = "") {
        val devices = ids.joinToString(",") { """{"id":"$it","platform":"android","previews":false,"lastPushAt":${lastPush?.let { t -> "\"${Instant.ofEpochMilli(t)}\"" }}}""" }
        routes.on(check, 200, """{"devices":[$devices]$keys}""")
    }

    /** The relay has forgotten this phone: it gives another endpoint. */
    private fun relayForgot(n: Int) {
        routes.on("POST /register", 201, """{"endpoint":"$relayUrl/push/rt-$n","token":"rt-$n"}""")
        routes.on("POST /api/push/devices", 200, device("i-$n"))
    }

    private suspend fun later(ms: Long): List<String> {
        clock.now += ms
        val before = routes.asked.size
        runCatching { registrar.refresh() }
        return routes.asked.drop(before)
    }

    @Test
    fun `a registration in place costs one call a week, and one after an update`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds("i-1", lastPush = clock.now + 5 * DAY)
        assertEquals(emptyList<String>(), later(6 * DAY))
        assertEquals(listOf(check), later(DAY + 1))
        assertEquals(emptyList<String>(), later(2 * HOUR))
        val before = routes.asked.size
        clock.now += 2 * HOUR
        repeat(2) { phone("0.2.0").refresh() }
        assertEquals(listOf(check), routes.asked.drop(before))
        assertNull(registrar.choice().problem)
    }

    @Test
    fun `nothing is asked offline, and the check is done once the network is back`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds("i-1")
        network.online.value = false
        assertEquals(emptyList<String>(), later(8 * DAY))
        network.online.value = true
        assertEquals(listOf(check), later(1))
    }

    @Test
    fun `a phone the relay forgot registers again by itself`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds()
        relayForgot(2)
        assertEquals(listOf(check, "GET /api/push/config", "POST /register", "POST /api/push/devices"), later(8 * DAY).take(4))
        val state = store.state!!
        assertEquals("i-2", state.registration!!.installId)
        assertFalse(state.registration.stale)
        assertNull(state.problem)
        assertEquals(0, fcm.deleted)
        // Looked at a day later, not a week; then as usual once a push came through.
        holds("i-2", lastPush = clock.now + HOUR)
        assertEquals(listOf(check), later(DAY + 1))
        assertEquals(0, store.state!!.lost)
        assertEquals(emptyList<String>(), later(2 * DAY))
    }

    @Test
    fun `a phone taken off from another device stays off, and says so`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        // The relay still knows it: the same endpoint comes back.
        holds()
        assertFalse("POST /api/push/devices" in later(8 * DAY))
        assertEquals(PushProblem.Removed, registrar.choice().problem)
        assertFalse(registrar.choice().enabled)
        assertEquals(emptyList<String>(), later(30 * DAY))
        // « Réactiver ».
        registrar.repair()
        assertTrue(registrar.choice().enabled)
        assertNull(registrar.choice().problem)
        assertEquals("i-1", store.state!!.registration!!.installId)
    }

    @Test
    fun `the reason is still asked when the relay did not answer the first time`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds()
        routes.on("POST /register", 503, "{}")
        later(8 * DAY)
        assertEquals(PushProblem.NotRegistered, registrar.choice().problem)
        routes.on("POST /register", 201, """{"endpoint":"$relayUrl/push/rt-1","token":"rt-1"}""")
        assertFalse("POST /api/push/devices" in later(2 * HOUR))
        assertEquals(PushProblem.Removed, registrar.choice().problem)
    }

    @Test
    fun `a repair that fails is said, and tried again once an hour at most, whatever asks`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds()
        routes.on("POST /register", 503, "{}")
        assertEquals(listOf(check, "GET /api/push/config", "POST /register"), later(8 * DAY))
        assertEquals(PushProblem.NotRegistered, registrar.choice().problem)
        assertTrue(registrar.choice().enabled)
        repeat(20) { assertEquals(emptyList<String>(), later(60_000)) }
        fcm.current = "fcm-2"
        val before = routes.asked.size
        registrar.onNewToken("fcm-2")
        assertEquals(before, routes.asked.size)
        assertEquals(1, later(HOUR).count { it == "GET /api/push/config" })
        // The person's own tap does not wait.
        relayForgot(3)
        registrar.repair()
        assertNull(registrar.choice().problem)
        assertEquals("fcm-2", store.state!!.registration!!.fcmToken)
    }

    @Test
    fun `lost twice in a row, the phone takes a new FCM token`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds()
        relayForgot(2)
        later(8 * DAY)
        assertEquals(0, fcm.deleted)
        relayForgot(3)
        later(DAY + 1)
        assertEquals(1, fcm.deleted)
        assertEquals(2, store.state!!.lost)
        assertEquals("i-3", store.state!!.registration!!.installId)
    }

    @Test
    fun `a server that changed its key or its relay gets a new registration`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds("i-1", lastPush = clock.now + 7 * DAY, keys = ""","vapidPublicKey":"$VAPID","relayUrl":"$relayUrl"""")
        assertEquals(listOf(check), later(8 * DAY))
        holds("i-1", lastPush = clock.now, keys = ""","vapidPublicKey":"other","relayUrl":"$relayUrl"""")
        relayForgot(2)
        val asked = later(8 * DAY)
        assertTrue("POST /api/push/devices" in asked)
        // The old install would only fail.
        assertTrue("DELETE /api/push/devices/i-1" in asked)
        assertEquals("i-2", store.state!!.registration!!.installId)
    }

    @Test
    fun `a quiet registration is made again before the relay forgets it`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds("i-1")
        repeat(4) { assertEquals(listOf(check), later(7 * DAY + 1)) }
        assertTrue("POST /register" in later(7 * DAY + 1))
        assertEquals(clock.now, store.state!!.registration!!.registeredAt)
    }

    @Test
    fun `a phone taken off stays off when its FCM token changes too`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds()
        clock.now += 2 * HOUR
        fcm.current = "fcm-2"
        // The relay still knows the phone by the token it had: nobody found it dead.
        registrar.onNewToken("fcm-2")
        assertEquals(1, routes.asked.count { it == "POST /api/push/devices" })
        assertEquals("fcm-1", routes.body("POST /register")["deviceToken"]!!.jsonPrimitive.content)
        assertEquals(PushProblem.Removed, registrar.choice().problem)
        assertFalse(registrar.choice().enabled)
    }

    @Test
    fun `a phone lost with its old FCM token registers with the new one`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds()
        relayForgot(2)
        clock.now += 2 * HOUR
        fcm.current = "fcm-2"
        registrar.refresh()
        assertEquals("i-2", store.state!!.registration!!.installId)
        assertEquals("fcm-2", store.state!!.registration!!.fcmToken)
        assertNull(registrar.choice().problem)
    }

    /** Registered through [old] by the token `fcm-1`, then lost by a server that has moved to another relay. */
    private suspend fun lostBy(old: MockWebServer) {
        serverReady()
        val oldUrl = old.url("/").toString().trimEnd('/')
        routes.on("GET /api/push/config", 200, """{"vapidPublicKey":"$VAPID","relayUrl":"$oldUrl"}""")
        old.enqueue(MockResponse().setResponseCode(201).setBody("""{"endpoint":"$oldUrl/push/ro-1","token":"ro-1"}"""))
        registrar.enable(previews = false)
        assertEquals("ro-1", store.state!!.registration!!.relayToken)
        routes.on("GET /api/push/config", 200, """{"vapidPublicKey":"$VAPID","relayUrl":"$relayUrl"}""")
        holds()
        relayForgot(2)
        clock.now += 8 * DAY
    }

    private fun backOnTheNewRelay(token: String) {
        val r = store.state!!.registration!!
        assertEquals(listOf(relayUrl, "rt-2", "i-2", token), listOf(r.relayUrl, r.relayToken, r.installId, r.fcmToken))
        assertNull(store.state!!.problem)
        assertTrue(store.state!!.enabled)
    }

    @Test
    fun `lost with a relay that is gone, the phone goes to the one the server names now`() = runTest {
        for (answer in listOf<MockResponse?>(null, MockResponse().setResponseCode(404), MockResponse().setResponseCode(403).setBody("""{"error":"x"}"""))) {
            for (token in listOf("fcm-2", "fcm-1")) {
                val old = MockWebServer().apply { start() }
                store.state = null
                fcm.current = "fcm-1"
                lostBy(old)
                if (answer == null) old.shutdown() else repeat(3) { old.enqueue(answer.clone()) }
                fcm.current = token
                registrar.refresh()
                backOnTheNewRelay(token)
                if (answer != null) old.shutdown()
            }
        }
    }

    @Test
    fun `taken off on purpose, a phone stays off when the server also moved to another relay`() = runTest {
        for (token in listOf("fcm-2", "fcm-1")) {
            val old = MockWebServer().apply { start() }
            store.state = null
            fcm.current = "fcm-1"
            lostBy(old)
            // The old relay still knows it.
            old.enqueue(MockResponse().setResponseCode(201).setBody("""{"endpoint":"x","token":"ro-1"}"""))
            old.enqueue(MockResponse().setResponseCode(204))
            fcm.current = token
            registrar.refresh()
            assertEquals(PushProblem.Removed, registrar.choice().problem)
            assertFalse(registrar.choice().enabled)
            old.shutdown()
        }
    }

    @Test
    fun `the relay the server still names is asked again later, not passed over`() = runTest {
        serverReady()
        registrar.enable(previews = false)
        holds()
        clock.now += 2 * HOUR
        fcm.current = "fcm-2"
        routes.on("POST /register", 503, "{}")
        runCatching { registrar.refresh() }
        assertEquals(PushProblem.NotRegistered, registrar.choice().problem)
        // It knows the phone after all: taken off on purpose.
        routes.on("POST /register", 201, """{"endpoint":"$relayUrl/push/rt-1","token":"rt-1"}""")
        later(2 * HOUR)
        assertEquals(PushProblem.Removed, registrar.choice().problem)
    }
}
