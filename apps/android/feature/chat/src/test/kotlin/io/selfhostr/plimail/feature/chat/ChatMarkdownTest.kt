package io.selfhostr.plimail.feature.chat

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertTimeoutPreemptively
import java.time.Duration

class ChatMarkdownTest {
    private fun plain(s: String) = ChatMarkdown.plainText(s)

    // The web's own cases (chatMarkdown.test.ts).
    @Test
    fun `the marks come off, as on the web`() {
        assertEquals("Failles exploitées sur le périmètre - PHP", plain("**Failles exploitées** sur le _périmètre_ - PHP"))
        assertEquals("voir exemple.com et npm i", plain("voir [exemple.com](https://exemple.com/a_(b)) et `npm i`"))
        assertEquals("gras vieux les deux", plain("[**gras**](https://exemple.com) ~~vieux~~ ***les deux***"))
        assertEquals("Titre Texte suite", plain("# Titre\n\nTexte\nsuite"))
        assertEquals("un deux trois quatre", plain("- un\n- deux\n  - trois\n\n1. quatre"))
        assertEquals("cité fort réponse", plain("> cité **fort**\n\n---\n\nréponse"))
        assertEquals("const a = 1;", plain("```js\nconst a = 1;\n```"))
        assertEquals("piège", plain("[piège](javascript:alert(1))"))
    }

    @Test
    fun `what is no mark stays as written`() {
        for (text in listOf("2 * 3 * 4", "snake_case_name", "C# et **", "#support")) assertEquals(text, plain(text))
        assertEquals("", plain("  \n "))
    }

    @Test
    fun `bold, italic and strike nest, and a triple run is bold around italic`() {
        val p = ChatMarkdown.parseBlocks("**gras _et italique_** ~~barré~~").single() as MdBlock.Paragraph
        val strong = p.children[0] as MdInline.Strong
        assertEquals(MdInline.Text("gras "), strong.children[0])
        assertTrue(strong.children[1] is MdInline.Em)
        assertTrue(p.children[2] is MdInline.Del)
        val both = (ChatMarkdown.parseBlocks("***les deux***").single() as MdBlock.Paragraph).children.single()
        assertTrue(both is MdInline.Strong && both.children.single() is MdInline.Em, both.toString())
    }

    @Test
    fun `a heading has its level, a list its items, a code block its language`() {
        val blocks = ChatMarkdown.parseBlocks("## Bilan\n\n- a\n- b\n\n3. c\n\n```kotlin\nval x = 1\n```")
        assertEquals(2, (blocks[0] as MdBlock.Heading).level)
        val list = blocks[1] as MdBlock.ListBlock
        assertEquals(false, list.ordered)
        assertEquals(2, list.items.size)
        assertEquals(true, (blocks[2] as MdBlock.ListBlock).ordered)
        val code = blocks[3] as MdBlock.CodeBlock
        assertEquals("kotlin", code.lang)
        assertEquals("val x = 1", code.text)
    }

    @Test
    fun `a report of a webhook with bold, a list and a link reads as blocks`() {
        val blocks = ChatMarkdown.parseBlocks("**Sauvegarde** terminée\n\n- 12 fichiers\n- 3 erreurs\n\nDétail : https://exemple.com/rapport.")
        assertEquals(3, blocks.size)
        val children = (blocks[2] as MdBlock.Paragraph).children
        // The full stop closing the sentence is not part of the link: it stays text after it.
        assertEquals("https://exemple.com/rapport", children.filterIsInstance<MdInline.Link>().single().href)
        assertEquals(MdInline.Text("."), children.last())
    }

    @Test
    fun `links are http, https and mailto only, raw HTML stays text`() {
        assertEquals("https://exemple.com/x", ChatMarkdown.safeHref(" https://exemple.com/x "))
        assertEquals("mailto:a@b.ch", ChatMarkdown.safeHref("mailto:a@b.ch"))
        for (bad in listOf("javascript:alert(1)", "data:text/html,x", "ftp://exemple.com", "file:///etc/passwd", "//exemple.com", "exemple.com", "", "http://")) {
            assertNull(ChatMarkdown.safeHref(bad), bad)
        }
        val p = ChatMarkdown.parseBlocks("<script>alert(1)</script> <b>x</b>").single() as MdBlock.Paragraph
        assertEquals(listOf<MdInline>(MdInline.Text("<script>alert(1)</script> <b>x</b>")), p.children)
        val unsafe = (ChatMarkdown.parseBlocks("[clic](javascript:alert(1))").single() as MdBlock.Paragraph).children.single()
        assertEquals(MdInline.Text("clic"), unsafe)
    }

    @Test
    fun `a backslash escapes a mark`() {
        assertEquals("*pas italique*", plain("\\*pas italique\\*"))
    }

    @Test
    fun `hostile input stays cheap and never throws`() {
        val hostile = listOf(
            "*".repeat(30_000),
            "**a ".repeat(6_000),
            "[".repeat(10_000) + "](" + "(".repeat(5_000),
            "> ".repeat(5_000) + "x",
            "- ".repeat(5_000) + "x",
            "  ".repeat(3_000) + "- x\n".repeat(2_000),
            "`".repeat(20_000),
            "[a](" + "b(".repeat(2_000) + ")".repeat(2_000) + ")",
            "_a".repeat(10_000),
            "http://" + "a".repeat(100_000),
        )
        for (text in hostile) {
            assertTimeoutPreemptively(Duration.ofSeconds(5)) { ChatMarkdown.safeBlocks(text) }
        }
        // The nesting is bounded: a deep quote does not recurse without end.
        val deep = ChatMarkdown.parseBlocks(">".repeat(200) + " x")
        assertTrue(deep.isNotEmpty())
    }

    @Test
    fun `a text longer than a post may hold is cut, not parsed whole`() {
        val blocks = ChatMarkdown.parseBlocks("a\n\n".repeat(ChatMarkdown.MAX_INPUT))
        assertTrue(blocks.size <= ChatMarkdown.MAX_INPUT / 3 + 1)
    }
}
