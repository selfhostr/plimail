package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.core.network.ServerUrlInterceptor

/** The colours of a body page, as CSS colours. */
data class BodyPalette(val text: String, val link: String, val quote: String, val background: String)

/**
 * The page a message body is shown in. The HTML is already sanitized by the server (spec mail.getBody); the
 * page adds a Content-Security-Policy that allows nothing but inline styles, `data:` images and the image
 * proxy on the placeholder host (see [BodyResources]). The page's own scripts never run: the policy has no
 * `script-src`, so `default-src 'none'` refuses every one; only the app's [BodyDarkening] script is evaluated.
 */
object BodyDocument {
    val baseUrl: String = ServerUrlInterceptor.PLACEHOLDER_BASE
    private val origin = baseUrl.trimEnd('/')

    val csp = "default-src 'none'; img-src $origin data:; style-src 'unsafe-inline'; font-src data:; " +
        "form-action 'none'; base-uri 'none'"

    /**
     * [dark] is the app's theme. An HTML email without a dark design of its own is laid out as sent (light, hidden)
     * and recoloured by [BodyDarkening] once it is, as on iOS; a text email that declares itself light only is drawn
     * light on [light]'s background, in its own card.
     */
    fun build(body: ReaderBody, dark: Boolean, darkPalette: BodyPalette, lightPalette: BodyPalette): String {
        val recolor = BodyDarkening.applies(body, dark)
        val useDark = dark && !body.lightOnly && !recolor
        val p = if (useDark) darkPalette else lightPalette
        val background = if (dark && body.lightOnly && !recolor) p.background else "transparent"
        val darkCss = if (useDark) BodyDarkening.usableDarkCss(body) else null
        val content = when {
            body.html != null -> body.html
            body.text != null -> "<div class=\"plimail-text\">${escape(body.text)}</div>"
            else -> ""
        }
        val scheme = if (useDark) "dark" else "light"
        return buildString {
            append("<!doctype html><html><head><meta charset=\"utf-8\">")
            append("<meta http-equiv=\"Content-Security-Policy\" content=\"").append(csp).append("\">")
            append("<meta name=\"referrer\" content=\"no-referrer\">")
            // HTML: no initial scale, so the WebView's overview mode zooms a mail wider than the screen (a 600 px
            // newsletter) out to fit it whole, and pinching zooms back in (retour 91). Text always fits.
            append("<meta name=\"viewport\" content=\"").append(if (body.html != null) HTML_VIEWPORT else TEXT_VIEWPORT).append("\">")
            append("<meta name=\"color-scheme\" content=\"").append(scheme).append("\">")
            append("<style id=\"pl-light\">")
            append("html{color-scheme:").append(scheme).append(";background:").append(background)
            append(";-webkit-text-size-adjust:100%}")
            append("body{margin:0;padding:").append(if (background == "transparent") "0" else "12px")
            append(";color:").append(p.text).append(";font:16px/1.55 system-ui,Roboto,sans-serif;overflow-wrap:anywhere}")
            append("img{max-width:100%!important;height:auto!important}table{max-width:100%!important}a{color:").append(p.link).append("}")
            append("blockquote{margin:0 0 0 4px;padding-left:12px;border-left:2px solid ").append(p.quote).append("}")
            append("pre,.plimail-text{white-space:pre-wrap}")
            append("</style>")
            if (darkCss != null) append("<style>").append(darkCss).append("</style>")
            if (recolor) append(BodyDarkening.styles(darkPalette))
            append("</head><body>").append(content).append("</body></html>")
        }
    }

    const val HTML_VIEWPORT = "width=device-width, minimum-scale=0.1, maximum-scale=5, user-scalable=yes"
    const val TEXT_VIEWPORT = "width=device-width, initial-scale=1"

    fun escape(text: String): String = buildString(text.length) {
        text.forEach { c ->
            when (c) {
                '&' -> append("&amp;")
                '<' -> append("&lt;")
                '>' -> append("&gt;")
                '"' -> append("&quot;")
                '\'' -> append("&#39;")
                else -> append(c)
            }
        }
    }
}
