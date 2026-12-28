package io.selfhostr.plimail.core.auth

import io.selfhostr.plimail.api.endpoints.AuthApi
import io.selfhostr.plimail.core.network.ServerUrl
import io.selfhostr.plimail.core.testing.MockServer
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.testTimeSource
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows

/** QR sign-in against a mock server, with the answers of specs/api/auth.md#qr-sign-in. */
class QrSignInTest {
    private val mock = MockServer()
    private val store = InMemorySessionStore()
    private val sessions = SessionRepository(store, mock.current)
    private val pairing = QrPairing(mock.api<AuthApi>(), mock.current, sessions)
    private val approval = QrApproval(mock.api<AuthApi>(), mock.current)
    private val base = mock.server.url("/").toString().trimEnd('/')
    private val code = "a".repeat(43)
    private val id = "Bc_-".repeat(10) + "xyz"

    @AfterEach
    fun close() = mock.close()

    @Test
    fun `payloads of both flows, with APP_URL on a path`() {
        val pair = QrPayload.parse("https://mail.example.org/qr#pair=$code")
        assertEquals(QrPayload.Pair(ServerUrl.parse("https://mail.example.org")!!, code), pair)
        val login = QrPayload.parse(" https://example.org/plimail/qr#login=$id ")
        assertEquals(QrPayload.Login(ServerUrl.parse("https://example.org/plimail")!!, id), login)
    }

    @Test
    fun `anything else is not a payload`() {
        listOf(
            "",
            "hello",
            "https://mail.example.org/qr",
            "https://mail.example.org/qr#pair=short",
            "https://mail.example.org/qr#other=$code",
            "https://mail.example.org/login#pair=$code",
            "http://mail.example.org/qr#pair=$code",
            "otpauth://totp/x?secret=y",
        ).forEach { assertNull(QrPayload.parse(it), it) }
    }

    @Test
    fun `the origin shown is the real host, in ASCII, without user info or path`() {
        fun origin(text: String) = QrPayload.parse(text)?.origin
        // User info before the @ is not the host.
        assertEquals("https://evil.example", origin("https://mail.example.org@evil.example/qr#pair=$code"))
        assertEquals("https://evil.example", origin("https://mail.example.org:x@evil.example/qr#pair=$code"))
        // A backslash is a slash in an http(s) URL (WHATWG, OkHttp): the host stays evil.example.
        assertEquals("https://evil.example", origin("https://evil.example\\@mail.example.org/qr#pair=$code"))
        // The path is not shown: it would read as the real name.
        assertEquals("https://evil.example", origin("https://evil.example/mail.example.org/qr#pair=$code"))
        // A lookalike IDN (Cyrillic a) is shown as punycode, the host is lower case, a non default port stays.
        assertEquals("https://xn--mil-6cd.example.org", origin("https://m\u0430il.example.org/qr#pair=$code"))
        assertEquals("https://mail.example.org:8443", origin("HTTPS://MAIL.Example.org:8443/qr#pair=$code"))
        assertEquals("https://mail.example.org", origin("https://mail.example.org:443/qr#pair=$code"))
        assertEquals("http://10.0.2.2:3000", origin("http://10.0.2.2:3000/qr#pair=$code"))
        // The stored server has no user info either.
        assertEquals("https://evil.example", QrPayload.parse("https://a:b@evil.example/qr#login=$id")!!.server.toString())
    }

    @Test
    fun `a claim never prints its verifier`() {
        val verifier = Pkce.verifier()
        val claim = QrClaim(ServerUrl.parse("https://mail.example.org")!!, id, verifier, 120)
        assertTrue(verifier !in claim.toString())
        assertTrue(verifier !in QrException(QrError.Expired).toString())
    }

    @Test
    fun `flow A waits paced, stops at the expiry, and a failed claim leaves no server behind`() = runTest {
        val payload = QrPayload.Pair(ServerUrl.parse(base)!!, code)
        mock.current.clear()
        mock.enqueueJson(404, """{"error":"Pairing code not found or expired","code":"expired"}""")
        assertThrows<QrException> { pairing.claim(payload, "P") }
        assertNull(mock.current.url)

        // A server that answers `claimed` at once: polled again only after the minimum interval.
        val claim = QrClaim(payload.server, id, Pkce.verifier(), 120)
        repeat(2) { mock.enqueueJson(200, """{"status":"claimed","expiresAt":"2026-12-04T10:02:00.000Z"}""") }
        mock.enqueueJson(200, completed)
        mock.current.set(payload.server, null)
        assertEquals("plmd_qr", pairing.await(claim, minInterval = kotlin.time.Duration.parse("200ms"), clock = testTimeSource).token)
        // Two short answers, two pauses of 200 ms. The pace is measured on the virtual clock: with the real one a
        // slow answer (a loaded machine) eats into the pause and the total is no longer fixed.
        assertEquals(400, testScheduler.currentTime)

        // Past the expiry: nothing is sent.
        val before = mock.server.requestCount
        val expired = QrClaim(payload.server, id, Pkce.verifier(), 0)
        assertEquals(QrError.Expired, assertThrows<QrException> { pairing.await(expired) }.error)
        assertEquals(before, mock.server.requestCount)
    }

    @Test
    fun `a 403 without a known code is a refusal, not a server error`() = runTest {
        val payload = QrPayload.Pair(ServerUrl.parse(base)!!, code)
        mock.current.clear()
        mock.enqueueJson(403, """{"error":"Missing required X-Requested-With header"}""")
        assertEquals(QrError.Refused, assertThrows<QrException> { pairing.claim(payload, "P") }.error)
        mock.enqueueJson(403, """{"error":"Pairing was refused","code":"denied"}""")
        assertEquals(QrError.Denied, assertThrows<QrException> { pairing.claim(payload, "P") }.error)
        mock.enqueueJson(500, """{"error":"Internal error"}""")
        assertEquals(QrError.Server, assertThrows<QrException> { pairing.claim(payload, "P") }.error)
    }

    @Test
    fun `S256 challenge of RFC 7636 appendix B, fresh 43 character verifiers`() {
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", Pkce.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
        val a = Pkce.verifier()
        assertTrue(Regex("^[A-Za-z0-9_-]{43}$").matches(a))
        assertTrue(a != Pkce.verifier())
    }

    private val completed = """
        {"status":"completed","token":"plmd_qr","device":{"id":"6f1c2b9e-1d2a-4c55-9a43-1b9f6f0d2c11","name":"Pixel 8",
        "platform":"android","createdAt":"2026-12-04T10:00:00.000Z","lastUsedAt":null,"lastIp":null,"current":false},
        "user":{"id":"0b8f4a3e-6a59-4d9f-8f8e-2d7c1c0e9a10","username":"alice","isAdmin":false,"totpEnabled":true,"displayName":null,"avatar":null}}
    """.trimIndent()

    @Test
    fun `flow A claims with a challenge, waits, then keeps the token`() = runTest {
        val payload = QrPayload.Pair(ServerUrl.parse(base)!!, code)
        mock.enqueueJson(200, """{"id":"$id","status":"claimed","expiresAt":"2026-12-04T10:02:00.000Z","expiresIn":120}""")
        val claim = pairing.claim(payload, "Pixel 8")
        assertEquals(id, claim.id)
        assertEquals(120, claim.expiresInSeconds)

        mock.enqueueJson(200, """{"status":"claimed","expiresAt":"2026-12-04T10:02:00.000Z"}""")
        assertEquals(PairStep.Waiting, pairing.exchange(claim))
        mock.enqueueJson(200, completed)
        val done = pairing.exchange(claim)
        assertTrue(done is PairStep.SignedIn)
        val stored = store.read()!!
        assertEquals(StoredSession(base, "plmd_qr", "6f1c2b9e-1d2a-4c55-9a43-1b9f6f0d2c11", "alice"), stored.copy(refreshedAt = null))
        assertTrue(stored.refreshedAt != null)
        assertEquals("plmd_qr", mock.current.bearer)

        val claimRequest = mock.server.takeRequest()
        assertEquals("/api/auth/qr/pairings/claim", claimRequest.path)
        assertNull(claimRequest.getHeader("Authorization"))
        val claimBody = Json.parseToJsonElement(claimRequest.body.readUtf8()).jsonObject
        assertEquals(code, claimBody["code"]?.jsonPrimitive?.content)
        assertEquals("S256", claimBody["codeChallengeMethod"]?.jsonPrimitive?.content)
        assertEquals("android", claimBody["platform"]?.jsonPrimitive?.content)
        assertEquals("Pixel 8", claimBody["deviceName"]?.jsonPrimitive?.content)
        val challenge = claimBody["codeChallenge"]?.jsonPrimitive?.content

        val exchange = mock.server.takeRequest()
        assertEquals("/api/auth/qr/pairings/exchange", exchange.path)
        val exchangeBody = Json.parseToJsonElement(exchange.body.readUtf8()).jsonObject
        assertEquals(id, exchangeBody["id"]?.jsonPrimitive?.content)
        assertEquals("20", exchangeBody["wait"]?.jsonPrimitive?.content)
        assertEquals(challenge, Pkce.challenge(exchangeBody["codeVerifier"]!!.jsonPrimitive.content))
    }

    @Test
    fun `flow A errors`() = runTest {
        val payload = QrPayload.Pair(ServerUrl.parse(base)!!, code)
        mock.enqueueJson(404, """{"error":"Pairing code not found or expired","code":"expired"}""")
        assertEquals(QrError.Expired, assertThrows<QrException> { pairing.claim(payload, "P") }.error)
        mock.enqueueJson(429, """{"error":"Too many attempts. Please try again later."}""")
        assertEquals(QrError.TooManyAttempts, assertThrows<QrException> { pairing.claim(payload, "P") }.error)

        // A claim that succeeded points the client at the server of the QR (a failed one clears it).
        mock.current.set(payload.server, null)
        val claim = QrClaim(payload.server, id, Pkce.verifier(), 120)
        suspend fun exchange(status: Int, json: String): QrError {
            mock.enqueueJson(status, json)
            return assertThrows<QrException> { pairing.exchange(claim) }.error
        }
        assertEquals(QrError.Denied, exchange(403, """{"error":"The pairing was refused on the computer","code":"denied"}"""))
        assertEquals(QrError.Expired, exchange(404, """{"error":"Pairing not found or expired","code":"expired"}"""))
        assertEquals(QrError.TooManyDevices, exchange(409, """{"error":"Too many devices","code":"too_many_devices"}"""))
        assertTrue(store.read() == null)
    }

    private val scanned = """
        {"id":"$id","status":"scanned","createdAt":"2026-12-04T10:00:00.000Z","expiresAt":"2026-12-04T10:02:00.000Z",
        "requester":{"ip":"203.0.113.7","location":null,"browser":"Firefox 140","os":"Linux",
        "userAgent":"Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0","sameNetwork":true},"pinRequired":true}
    """.trimIndent()

    @Test
    fun `flow B scans, then approves with the PIN`() = runTest {
        mock.current.set(ServerUrl.parse(base)!!, "plmd_me")
        mock.enqueueJson(200, scanned)
        val request = approval.scan(QrPayload.Login(ServerUrl.parse(base)!!, id))
        assertEquals("Firefox 140", request.requester.browser)
        assertTrue(request.pinRequired)
        mock.enqueueJson(200, """{"ok":true}""")
        approval.approve(id, "1234")

        val scan = mock.server.takeRequest()
        assertEquals("/api/auth/qr/logins/$id/scan", scan.path)
        assertEquals("Bearer plmd_me", scan.getHeader("Authorization"))
        val approve = mock.server.takeRequest()
        assertEquals("/api/auth/qr/logins/$id/approve", approve.path)
        assertEquals("1234", Json.parseToJsonElement(approve.body.readUtf8()).jsonObject["pin"]?.jsonPrimitive?.content)
    }

    @Test
    fun `flow B refuses a QR of another server without calling it`() = runTest {
        mock.current.set(ServerUrl.parse(base)!!, "plmd_me")
        val error = assertThrows<QrException> { approval.scan(QrPayload.Login(ServerUrl.parse("https://evil.example")!!, id)) }.error
        assertEquals(QrError.OtherServer, error)
        assertEquals(0, mock.server.requestCount)
    }

    @Test
    fun `flow B errors`() = runTest {
        mock.current.set(ServerUrl.parse(base)!!, "plmd_me")
        suspend fun approve(status: Int, json: String): QrError {
            mock.enqueueJson(status, json)
            return assertThrows<QrException> { approval.approve(id, "1") }.error
        }
        assertEquals(QrError.WrongPin, approve(403, """{"error":"Incorrect PIN","code":"wrong_pin"}"""))
        assertEquals(QrError.PinRequired, approve(403, """{"error":"Enter your lock PIN to approve","code":"pin_required"}"""))
        assertEquals(QrError.MfaRequired, approve(403, """{"error":"x","code":"mfa_required"}"""))
        assertEquals(QrError.ReauthRequired, approve(403, """{"error":"x","code":"reauth_required"}"""))
        assertEquals(QrError.TooManyAttempts, approve(429, """{"error":"Too many attempts. Please try again later."}"""))
        assertEquals(QrError.AlreadyDecided, approve(409, """{"error":"Already decided","code":"already_decided"}"""))
        assertEquals(QrError.Expired, approve(404, """{"error":"Sign-in request not found"}"""))
        assertEquals(QrError.Locked, approve(423, """{"error":"Locked","locked":true}"""))
        assertEquals(QrError.SignedOut, approve(401, """{"error":"Not authenticated"}"""))
        mock.enqueueJson(200, """{"ok":true}""")
        approval.deny(id)
        repeat(9) { mock.server.takeRequest() }
        assertEquals("/api/auth/qr/logins/$id/deny", mock.server.takeRequest().path)
    }
}
