package io.selfhostr.plimail.feature.settings

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource

class MicrosoftPageTest {
    @ParameterizedTest
    @ValueSource(
        strings = [
            "https://www.microsoft.com/link",
            "https://microsoft.com/devicelogin",
            "https://login.microsoftonline.com/common/oauth2/deviceauth?otc=ABC&x=1",
            "https://login.live.com/oauth20_remoteconnect.srf",
            "https://live.com",
            "HTTPS://WWW.Microsoft.com/link",
            "https://www.microsoft.com?x=1",
        ],
    )
    fun `Microsoft's own pages are opened as they came`(url: String) = assertEquals(url, microsoftPage(url))

    @ParameterizedTest
    @ValueSource(
        strings = [
            "",
            "http://www.microsoft.com/link",
            "//www.microsoft.com/link",
            "www.microsoft.com/link",
            "javascript:alert(1)//https://microsoft.com/",
            "intent://www.microsoft.com/link#Intent;scheme=https;package=evil;end",
            "file:///etc/hosts",
            "https:/www.microsoft.com/link",
            "https:www.microsoft.com/link",
            "https:///www.microsoft.com/link",
            "https://evil.com/microsoft.com",
            "https://evil.com/?https://microsoft.com/",
            "https://evil.com#microsoft.com",
            "https://microsoft.com.evil.com/link",
            "https://evilmicrosoft.com/link",
            "https://microsoft.com-evil.com/",
            "https://notlive.com/",
            "https://microsoft.co/link",
            "https://microsoft.com@evil.com/link",
            "https://microsoft.com:pw@evil.com/link",
            "https://user@microsoft.com/link",
            "https://microsoft.com:8443/link",
            "https://microsoft.com:@evil.com/",
            "https://evil.com\\@microsoft.com/link",
            "https://evil.com\\.microsoft.com/link",
            "https://microsoft.com\\@evil.com/link",
            "https://evil.com%2F.microsoft.com/link",
            "https://evil.com%00.microsoft.com/link",
            "https://evil.com/.microsoft.com",
            "https://evil.com?.microsoft.com/",
            "https://evil.com#.microsoft.com/",
            "https://.microsoft.com/link",
            "https://a..microsoft.com/link",
            "https://-a.microsoft.com/link",
            "https://microsoft.com./link",
            "https://micrоsoft.com/link",
            "https://evil。com/microsoft.com",
            "https://evil.com／.microsoft.com/",
            " https://www.microsoft.com/link",
            "https://www.microsoft.com/link ",
            "https://www.microsoft.com/link\n",
            "https://www.microsoft.com/\r\nHost: evil.com",
            "https://evil.com\t.microsoft.com/",
            "https://www.microsoft.com/a b",
            "https://[::1].microsoft.com/",
            "https://20.190.151.7/link",
        ],
    )
    fun `anything else is refused`(url: String) = assertNull(microsoftPage(url))
}
