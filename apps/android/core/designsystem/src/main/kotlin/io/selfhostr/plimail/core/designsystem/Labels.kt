package io.selfhostr.plimail.core.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

/** A label of the user (`labels.list`): what a chip and the picker draw. [color] is an opaque ARGB value, null when the server's is not a colour. */
data class LabelOption(val id: String, val name: String, val color: Long?)

/** `#7da9ff` as an opaque ARGB value; null when it is not a colour. */
fun parseLabelColor(hex: String?): Long? {
    val digits = hex?.trim()?.removePrefix("#") ?: return null
    if (digits.length != 6) return null
    return digits.toLongOrNull(16)?.let { 0xFF000000L or it }
}

/** The labels of a message once some are added and some removed (the web's `withLabels`); order kept, no duplicate. */
fun withLabels(labels: List<String>, add: List<String>, remove: List<String>): List<String> {
    val dropped = remove.toSet()
    val result = labels.filter { it !in dropped }.toMutableList()
    add.forEach { if (it !in result) result += it }
    return result
}

/** What a message selection holds of one label: on all of them, on none, or on some. */
fun labelState(id: String, current: List<List<String>>): Boolean? {
    val have = current.count { id in it }
    return when {
        have == 0 -> false
        have == current.size -> true
        else -> null
    }
}

/** A tap on a label: on, then off, then (for a label only some of the messages hold) left as it is. */
fun nextLabelChoice(choice: Boolean?, initial: Boolean?): Boolean? = when (choice) {
    null -> true
    true -> false
    false -> if (initial == null) null else true
}

/** The labels to add and to remove to go from [current] (one list per message) to what [choice] says. */
fun labelDiff(current: List<List<String>>, choice: Map<String, Boolean?>): Pair<List<String>, List<String>> {
    val add = ArrayList<String>()
    val remove = ArrayList<String>()
    choice.forEach { (id, wanted) ->
        val now = labelState(id, current)
        if (wanted != null && wanted != now) (if (wanted) add else remove) += id
    }
    return add to remove
}

/** One label on a row or in the reader: its colour, then its name. */
@Composable
fun LabelChip(label: LabelOption, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    Row(
        modifier.clip(CircleShape).background(colors.selected).padding(horizontal = Space.s4, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s2),
    ) {
        Box(Modifier.size(7.dp).clip(CircleShape).background(label.color?.let(::Color) ?: colors.ink3))
        Text(label.name, style = TextStyle(fontSize = FontSize.sm), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/** The labels of a message side by side, wrapped onto further lines when they do not fit. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LabelChips(labels: List<LabelOption>, modifier: Modifier = Modifier) {
    if (labels.isEmpty()) return
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(Space.s3), verticalArrangement = Arrangement.spacedBy(Space.s3)) {
        labels.forEach { LabelChip(it) }
    }
}

/**
 * « Étiquettes » of one or several messages: a tap cycles a label through put on, taken off and (for a label only
 * some of the messages hold) left as it is. « Terminé » hands the difference to [onApply].
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LabelPickerSheet(
    labels: List<LabelOption>,
    current: List<List<String>>,
    onApply: (add: List<String>, remove: List<String>) -> Unit,
    onDismiss: () -> Unit,
) {
    val colors = PlimailTheme.colors
    var choice by remember { mutableStateOf<Map<String, Boolean?>>(emptyMap()) }
    fun chosen(id: String): Boolean? = if (id in choice) choice[id] else labelState(id, current)
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = colors.surfaceRaised) {
        Column(Modifier.navigationBarsPadding().padding(bottom = Space.s8)) {
            Row(Modifier.fillMaxWidth().padding(start = Space.s8, end = Space.s4), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    stringResource(R.string.labels_title),
                    modifier = Modifier.weight(1f).semantics { heading() },
                    style = TextStyle(fontSize = FontSize.navTitle, fontWeight = FontWeight.SemiBold),
                    color = colors.ink,
                )
                TextButton(onClick = onDismiss, modifier = Modifier.heightIn(min = Size.touch)) {
                    Text(stringResource(R.string.labels_cancel), color = colors.ink2)
                }
                TextButton(
                    onClick = { val (add, remove) = labelDiff(current, choice); onApply(add, remove) },
                    enabled = labels.isNotEmpty(),
                    modifier = Modifier.heightIn(min = Size.touch),
                ) { Text(stringResource(R.string.labels_done), color = colors.info) }
            }
            if (labels.isEmpty()) {
                Text(
                    stringResource(R.string.labels_none),
                    modifier = Modifier.padding(horizontal = Space.s8, vertical = Space.s6),
                    style = TextStyle(fontSize = FontSize.base), color = colors.ink2,
                )
            } else {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    labels.forEach { label ->
                        val value = chosen(label.id)
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 52.dp)
                                .clickable(role = Role.Checkbox) { choice = choice + (label.id to nextLabelChoice(value, labelState(label.id, current))) }
                                .padding(horizontal = Space.s8),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(Space.s6),
                        ) {
                            Box(Modifier.size(10.dp).clip(CircleShape).background(label.color?.let(::Color) ?: colors.ink3))
                            Text(label.name, modifier = Modifier.weight(1f), style = TextStyle(fontSize = FontSize.input), color = colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            when (value) {
                                true -> Icon(Symbols.Check, stringResource(R.string.labels_on), tint = colors.info, modifier = Modifier.size(20.dp))
                                null -> Text("−", color = colors.ink2, style = TextStyle(fontSize = FontSize.xl))
                                false -> Unit
                            }
                        }
                    }
                }
            }
        }
    }
}
