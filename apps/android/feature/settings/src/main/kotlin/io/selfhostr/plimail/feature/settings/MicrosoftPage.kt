package io.selfhostr.plimail.feature.settings

/**
 * [url] when the app may open it to type the code: `https`, on microsoft.com, microsoftonline.com, live.com or one of
 * their subdomains, else null. The address comes from the server. It is matched whole against the few characters such
 * an address needs rather than parsed: no user part, port, backslash, space or non-ASCII letter gets through, so the
 * browser cannot read another host in it than the one checked here.
 */
internal fun microsoftPage(url: String): String? = url.takeIf { it.length <= 2048 && MICROSOFT_PAGE.matches(it) }

private val MICROSOFT_PAGE = Regex(
    """https://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){0,8}(?:microsoft|microsoftonline|live)\.com(?:[/?#][A-Za-z0-9/?#&=%+._~:;,@!$'()*-]*)?""",
    RegexOption.IGNORE_CASE,
)
