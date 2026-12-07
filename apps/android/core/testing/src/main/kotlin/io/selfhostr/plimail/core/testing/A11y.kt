package io.selfhostr.plimail.core.testing

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsNodeInteractionsProvider
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density

/** The largest system font size: Settings > Display > Font size at its top, plus Display size. */
const val LARGEST_FONT_SCALE = 2.0f

/** Runs [content] as a phone set to the largest font size. */
@Composable
fun AtFontScale(scale: Float = LARGEST_FONT_SCALE, content: @Composable () -> Unit) {
    val d = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(d.density, scale), content = content)
}

/**
 * What a screen reader and a thumb need from every control on screen, as one list of problems (empty = fine):
 *  - an actionable node is at least [minDp] wide and tall (layout size, not Compose's invisible touch expansion);
 *  - it has a name a screen reader can say: text, content description or a label;
 *  - a button-like node's own text is not cut off (a truncated action label hides what the action does).
 */
fun SemanticsNodeInteractionsProvider.a11yProblems(minDp: Float = 48f): List<String> {
    val problems = mutableListOf<String>()
    val nodes = onAllNodes(hasClickAction() or hasSetTextAction()).fetchSemanticsNodes()
    for (node in nodes) {
        val config = node.config
        val name = node.name()
        val label = name ?: "<unnamed ${node.id}>"
        val d = node.layoutInfo.density
        // Layout size, not the visible part: a row half scrolled off still has its whole size.
        if (node.size.width == 0 || node.size.height == 0) continue
        val w = node.size.width / d.density
        val h = node.size.height / d.density
        if (w < minDp - 0.5f || h < minDp - 0.5f) problems += "$label is ${w.toInt()} x ${h.toInt()} dp, under $minDp"
        if (name == null) problems += "$label has no text, description or label"
        val role = config.getOrNull(SemanticsProperties.Role)
        if (role == Role.Button || role == Role.Tab || role == Role.Checkbox || role == Role.Switch || role == Role.RadioButton) {
            val results = mutableListOf<TextLayoutResult>()
            config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(results)
            if (results.any { it.isCut() }) problems += "$label is truncated"
        }
    }
    return problems
}

private fun SemanticsNode.name(): String? {
    val c = config
    c.getOrNull(SemanticsProperties.ContentDescription)?.joinToString(" ")?.takeIf { it.isNotBlank() }?.let { return it }
    c.getOrNull(SemanticsProperties.Text)?.joinToString(" ") { it.text }?.takeIf { it.isNotBlank() }?.let { return it }
    c.getOrNull(SemanticsProperties.EditableText)?.text?.takeIf { it.isNotBlank() }?.let { return it }
    return null
}

/** Fails with every problem of [a11yProblems], so one run shows them all. */
fun SemanticsNodeInteractionsProvider.assertAccessible(minDp: Float = 48f) {
    val problems = a11yProblems(minDp)
    if (problems.isNotEmpty()) throw AssertionError("Accessibility problems:\n" + problems.joinToString("\n") { "  - $it" })
}


/** Cut off: a line ends in an ellipsis. */
private fun TextLayoutResult.isCut(): Boolean =
    (0 until lineCount).any { isLineEllipsized(it) }
