package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.core.network.PlimailHttp
import io.selfhostr.plimail.core.testing.MockServer
import okhttp3.mockwebserver.MockResponse
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BodyTest {
    private val mock = MockServer(token = "t")
    private val resources = BodyResources(PlimailHttp.client(mock.current))
    private val proxy = "http://plimail.invalid/api/mail/messages/$MESSAGE/image?u=https%3A%2F%2Fcdn.exemple.ch%2Fa.png&w=300"

    @AfterEach
    fun close() = mock.close()

    private val dark = BodyPalette("#D4D7DC", "#7DA9FF", "#23272E", "#07080A")
    private val light = BodyPalette("#262626", "#1F5FC4", "#D2D2D2", "#FFFFFF")
    private fun body(html: String? = "<p>Salut</p>", text: String? = null, darkCss: String? = null, lightOnly: Boolean = false) =
        ReaderBody(html, text, darkCss, lightOnly, emptyList(), imagesHidden = false)

    @Test
    fun `only this message's image proxy on the placeholder host is allowed`() {
        assertTrue(resources.isAllowed(MESSAGE, proxy))
        assertTrue(resources.isAllowed(MESSAGE.uppercase(), proxy))
        assertFalse(resources.isAllowed(EARLIER, proxy))
        assertFalse(resources.isAllowed(MESSAGE, "https://cdn.exemple.ch/a.png"))
        assertFalse(resources.isAllowed(MESSAGE, "http://plimail.invalid/api/mail/messages/$MESSAGE/raw.eml"))
        assertFalse(resources.isAllowed(MESSAGE, "http://plimail.invalid/api/mail/messages/$MESSAGE/image"))
        assertFalse(resources.isAllowed(MESSAGE, "http://plimail.invalid:8080/api/mail/messages/$MESSAGE/image?u=x"))
        assertFalse(resources.isAllowed(MESSAGE, "file:///android_asset/x.png"))
    }

    @Test
    fun `the proxy is fetched with the device token, and only an image is served`() {
        mock.server.enqueue(MockResponse().setHeader("Content-Type", "image/png; charset=binary").setBody("png"))
        val image = resources.fetch(MESSAGE, proxy)!!
        assertEquals("image/png", image.mimeType)
        assertEquals("png", image.stream.readBytes().decodeToString())
        val request = mock.server.takeRequest()
        assertEquals("/api/mail/messages/$MESSAGE/image?u=https%3A%2F%2Fcdn.exemple.ch%2Fa.png&w=300", request.path)
        assertEquals("Bearer t", request.getHeader("Authorization"))

        mock.server.enqueue(MockResponse().setHeader("Content-Type", "text/html").setBody("<script>"))
        assertNull(resources.fetch(MESSAGE, proxy))
        mock.server.enqueue(MockResponse().setResponseCode(404))
        assertNull(resources.fetch(MESSAGE, proxy))
        assertNull(resources.fetch(MESSAGE, "https://cdn.exemple.ch/a.png"))
        assertEquals(3, mock.server.requestCount)
    }

    @Test
    fun `the page carries a CSP that allows nothing but the proxy and inline styles`() {
        val page = BodyDocument.build(body(), dark = true, dark, light)
        assertTrue(page.contains("""<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src http://plimail.invalid data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'">"""))
        assertTrue(page.contains("color-scheme:dark"))
        assertTrue(page.contains("<body><p>Salut</p></body>"))
        assertTrue(page.indexOf("Content-Security-Policy") < page.indexOf("<body>"))
    }

    @Test
    fun `a text body is escaped`() {
        val page = BodyDocument.build(body(html = null, text = "<b>a</b> & \"b\""), dark = false, dark, light)
        assertTrue(page.contains("""<div class="plimail-text">&lt;b&gt;a&lt;/b&gt; &amp; &quot;b&quot;</div>"""))
    }

    @Test
    fun `dark CSS only in the dark theme, never one that closes its style`() {
        assertTrue(BodyDocument.build(body(darkCss = "p{color:#fff}"), dark = true, dark, light).contains("<style>p{color:#fff}</style>"))
        assertFalse(BodyDocument.build(body(darkCss = "p{color:#fff}"), dark = false, dark, light).contains("p{color:#fff}"))
        assertFalse(BodyDocument.build(body(darkCss = "p{}</STYLE><img src=x>"), dark = true, dark, light).contains("<img src=x>"))
    }

    @Test
    fun `a light-only email is drawn light on white in the dark theme`() {
        val page = BodyDocument.build(body(lightOnly = true, darkCss = "p{color:#fff}"), dark = true, dark, light)
        assertTrue(page.contains("color-scheme:light;background:#FFFFFF"))
        assertTrue(page.contains("color:#262626"))
        assertFalse(page.contains("p{color:#fff}"))
    }

    @Test
    fun `an HTML mail is fitted to the width and can be pinched, a text one stays at its size`() {
        val html = BodyDocument.build(body(), dark = false, dark, light)
        assertTrue(html.contains("""<meta name="viewport" content="width=device-width, minimum-scale=0.1, maximum-scale=5, user-scalable=yes">"""))
        // An initial scale would pin a wide newsletter at 100 %, cut off on the right.
        assertFalse(html.contains("initial-scale"))
        val text = BodyDocument.build(body(html = null, text = "Salut"), dark = false, dark, light)
        assertTrue(text.contains("""content="width=device-width, initial-scale=1""""))
    }
}
