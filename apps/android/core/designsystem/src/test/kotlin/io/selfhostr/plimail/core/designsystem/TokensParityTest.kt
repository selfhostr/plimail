package io.selfhostr.plimail.core.designsystem

import androidx.compose.ui.graphics.toArgb
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.Test
import java.io.File

/** The Kotlin colours equal the web tokens (`packages/tokens/src/tokens.css`, generated from tokens.ts). */
class TokensParityTest {
    private val css: String? = System.getProperty("plimail.tokensCss")?.let(::File)?.takeIf { it.isFile }?.readText()

    private fun parse(block: String): Map<String, Int> =
        Regex("""--c-([a-z0-9-]+): #([0-9a-f]{6});""").findAll(block).associate { m ->
            val name = m.groupValues[1].split('-').let { p -> p[0] + p.drop(1).joinToString("") { it.replaceFirstChar(Char::uppercase) } }
            name to (0xFF000000.toInt() or m.groupValues[2].toInt(16))
        }

    private fun check(expected: Map<String, Int>, actual: PlimailColors) {
        val kotlin = actual.byName().mapValues { it.value.toArgb() }
        assertEquals(expected.keys.sorted(), kotlin.keys.sorted(), "token names")
        expected.forEach { (name, argb) -> assertEquals(argb, kotlin[name], name) }
    }

    @Test
    fun `dark colours match the web`() {
        assumeTrue(css != null, "tokens.css not found")
        check(parse(css!!.substringBefore(":root[data-theme=\"light\"]")), DarkColors)
    }

    @Test
    fun `light colours match the web`() {
        assumeTrue(css != null, "tokens.css not found")
        val light = css!!.substringAfter(":root[data-theme=\"light\"]").substringBefore("}")
        check(parse(light), LightColors)
    }
}
