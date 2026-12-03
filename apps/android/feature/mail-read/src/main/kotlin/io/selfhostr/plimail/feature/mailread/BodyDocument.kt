package io.selfhostr.plimail.feature.mailread

import io.selfhostr.plimail.core.network.ServerUrlInterceptor

/** The colours of a body page, as CSS colours. */
data class BodyPalette(val text: String, val link: String, val quote: String, val background: String)

/**
 * The page a message body is shown in. The HTML is already sanitized by the server (spec mail.getBody); the
 * page adds a Content-Security-Policy that allows nothing but inline styles, `data:` images and the image
 * proxy on the placeholder host (see [BodyResources]), and the WebView runs without JavaScript.
 */
object BodyDocument {
    val baseUrl: String = ServerUrlInterceptor.PLACEHOLDER_BASE
    private val origin = baseUrl.trimEnd('/')

    val csp = "default-src 'none'; img-src $origin data:; style-src 'unsafe-inline'; font-src data:; " +
        "form-action 'none'; base-uri 'none'"

    /**
     * [dark] is the app's theme; an email that declares itself light only is drawn light on [light]'s
     * background, in its own card.
     */
    fun build(body: ReaderBody, dark: Boolean, darkPalette: BodyPalette, lightPalette: BodyPalette): String {
        val useDark = dark && !body.lightOnly
        val p = if (useDark) darkPalette else lightPalette
        val background = if (dark && body.lightOnly) p.background else "transparent"
        val darkCss = body.darkCss?.takeIf { useDark && !it.contains("</style", ignoreCase = true) }
        val content = when {
            body.html != null -> body.html
            body.text != null -> "<div class=\"plimail-text\">${escape(body.text)}</div>"
            else -> ""
        }
        return buildString {
            append("<!doctype html><html><head><meta charset=\"utf-8\">")
            append("<meta http-equiv=\"Content-Security-Policy\" content=\"").append(csp).append("\">")
            append("<meta name=\"referrer\" content=\"no-referrer\">")
            append("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">")
            append("<meta name=\"color-scheme\" content=\"").append(if (useDark) "dark" else "light").append("\">")
            append("<style>")
            append("html{color-scheme:").append(if (useDark) "dark" else "light").append(";background:").append(background)
            append(";-webkit-text-size-adjust:100%}")
            append("body{margin:0;padding:").append(if (background == "transparent") "0" else "12px")
            append(";color:").append(p.text).append(";font:16px/1.55 system-ui,Roboto,sans-serif;overflow-wrap:anywhere}")
            append("img{max-width:100%;height:auto}table{max-width:100%}a{color:").append(p.link).append("}")
            append("blockquote{margin:0 0 0 4px;padding-left:12px;border-left:2px solid ").append(p.quote).append("}")
            append("pre,.plimail-text{white-space:pre-wrap}")
            append("</style>")
            if (darkCss != null) append("<style>").append(darkCss).append("</style>")
            append("</head><body>").append(content).append("</body></html>")
        }
    }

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
