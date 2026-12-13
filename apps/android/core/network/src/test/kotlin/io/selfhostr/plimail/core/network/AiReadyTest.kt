package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.models.AiSettings
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class AiReadyTest {
    private fun settings(json: String) = PlimailHttp.json.decodeFromString<AiSettings>(json)

    private fun personal(enabled: Boolean = true, hasKey: Boolean = true, model: String? = null, defaultModel: String? = "m", needsKey: Boolean = true) =
        settings(
            """{"enabled":$enabled,"source":"personal","instance":null,"provider":"p","model":${model?.let { "\"$it\"" }},"baseUrl":null,
            "hasKey":$hasKey,"translateTo":"fr","providers":[{"id":"p","label":"P","local":false,"needsKey":$needsKey,
            "needsBaseUrl":false,"defaultModel":${defaultModel?.let { "\"$it\"" }}}]}""",
        )

    @Test
    fun `the instance's account is enough when it is ready and the assistant is on`() {
        val json = """{"enabled":true,"source":"instance","instance":{"provider":"p","label":"P","model":"m","local":false},
            "provider":null,"model":null,"baseUrl":null,"hasKey":false,"translateTo":"fr","providers":[]}"""
        assertTrue(settings(json).isReady())
        assertFalse(settings(json.replace("\"enabled\":true", "\"enabled\":false")).isReady())
        assertFalse(settings(json.replace(Regex("\"instance\":\\{[^}]*\\}"), "\"instance\":null")).isReady())
    }

    @Test
    fun `a personal account needs the switch, a key, and a model`() {
        assertTrue(personal().isReady())
        assertFalse(personal(enabled = false).isReady())
        assertFalse(personal(hasKey = false).isReady())
        assertTrue(personal(hasKey = false, needsKey = false).isReady())
        assertFalse(personal(defaultModel = null).isReady())
        assertTrue(personal(defaultModel = null, model = "x").isReady())
    }
}
