package io.selfhostr.plimail.feature.contacts

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols

// The pieces of the iOS contacts (apps/ios Components.swift) the contacts screens share, kept in this module.

/**
 * The capsule at the top of Contacts (iOS SearchCapsule): 48 high on the 16 margins. At rest a magnifier and the
 * prompt, a tap opening the search; while searching a back arrow, the live field and a cross that clears it.
 */
@Composable
internal fun SearchCapsule(
    prompt: String,
    active: Boolean,
    query: String,
    onQuery: (String) -> Unit,
    onOpen: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val colors = PlimailTheme.colors
    val focus = remember { FocusRequester() }
    val focusManager = LocalFocusManager.current
    Row(
        modifier = modifier.padding(start = Space.s8, end = Space.s8, top = Space.s2).fillMaxWidth().height(48.dp)
            .clip(RoundedCornerShape(24.dp)).background(colors.surface2).padding(end = if (active) 0.dp else Space.s8),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (active) {
            SquareIcon(Symbols.ArrowBack, stringResource(R.string.contacts_back), colors.ink, 20.dp, onBack)
            val label = stringResource(R.string.contacts_search)
            BasicTextField(
                value = query,
                onValueChange = onQuery,
                singleLine = true,
                textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                cursorBrush = SolidColor(colors.ink),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { focusManager.clearFocus() }),
                modifier = Modifier.weight(1f).fillMaxHeight().focusRequester(focus).semantics { contentDescription = label },
                // The whole height of the capsule takes the touch; the text sits in its middle.
                decorationBox = { field ->
                    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.CenterStart) {
                        if (query.isEmpty()) Text(prompt, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1)
                        field()
                    }
                },
            )
            if (query.isNotEmpty()) {
                SquareIcon(Symbols.Close, stringResource(R.string.contacts_search_clear), colors.ink2, 16.dp) { onQuery("") }
            }
            LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
        } else {
            Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                Icon(Symbols.Search, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(18.dp))
            }
            Box(
                modifier = Modifier.weight(1f).fillMaxHeight().clickable(role = Role.Button, onClick = onOpen),
                contentAlignment = Alignment.CenterStart,
            ) {
                Text(prompt, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1)
            }
        }
    }
}

/** A 48 square around an icon, as the capsule's back arrow and cross. */
@Composable
private fun SquareIcon(icon: ImageVector, label: String, tint: Color, size: Dp, onClick: () -> Unit) {
    Box(
        modifier = Modifier.size(48.dp).clickable(role = Role.Button, onClickLabel = label, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(size)) }
}

/** A filter chip (iOS FilterChip): 32 high in a 48 target (the Android minimum), filled with the primary colour when chosen. */
@Composable
internal fun FilterChip(label: String, selected: Boolean, role: Role = Role.Tab, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Box(
        modifier = Modifier.heightIn(min = Size.touch).clickable(role = role, onClick = onClick).semantics { this.selected = selected },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = Modifier.height(32.dp).clip(CircleShape).background(if (selected) colors.primary else colors.surface2)
                .padding(horizontal = Space.s6),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                label,
                style = TextStyle(fontSize = 13.sp, fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal),
                color = if (selected) colors.onPrimary else colors.ink,
                maxLines = 1,
            )
        }
    }
}

/**
 * The new-thing button at the bottom right (iOS FloatingButton): a 56 high rounded rectangle with its symbol and
 * label; [expanded] false (the list scrolled down) shrinks it, animated, to the symbol alone.
 */
@Composable
internal fun FloatingButton(icon: ImageVector, title: String, expanded: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    val shape = RoundedCornerShape(18.dp)
    Row(
        modifier = modifier.shadow(8.dp, shape).clip(shape).background(colors.primary)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = title }
            .height(56.dp).padding(start = if (expanded) 16.dp else 17.dp, end = if (expanded) 20.dp else 17.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(22.dp))
        AnimatedVisibility(
            visible = expanded,
            enter = expandHorizontally(tween(220)) + fadeIn(tween(220)),
            exit = shrinkHorizontally(tween(220)) + fadeOut(tween(220)),
        ) {
            Text(
                title,
                modifier = Modifier.padding(start = Space.s5).clearAndSetSemantics {},
                style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                color = colors.onPrimary,
                maxLines = 1,
            )
        }
    }
}

/** Rows on the raised surface in a rounded box (iOS Card), a line between them. */
@Composable
internal fun ContactsCard(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val colors = PlimailTheme.colors
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.surfaceRaised,
        border = BorderStroke(1.dp, colors.line),
        modifier = modifier.fillMaxWidth(),
    ) { Column(content = content) }
}

@Composable
internal fun RowDivider(modifier: Modifier = Modifier) {
    HorizontalDivider(modifier = modifier, color = PlimailTheme.colors.line, thickness = 1.dp)
}

/** An empty or failed list (iOS EmptyState): a symbol, the text, and « Réessayer » after a failure. */
@Composable
internal fun EmptyState(text: String, icon: ImageVector?, retry: (() -> Unit)? = null) {
    val colors = PlimailTheme.colors
    Column(
        modifier = Modifier.fillMaxSize().padding(32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(Space.s6, Alignment.CenterVertically),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(34.dp))
        Text(text, style = TextStyle(fontSize = 15.sp, textAlign = TextAlign.Center), color = colors.ink2)
        if (retry != null) {
            Box(
                modifier = Modifier.heightIn(min = Size.touch).clip(RoundedCornerShape(8.dp))
                    .clickable(role = Role.Button, onClick = retry).padding(horizontal = Space.s6),
                contentAlignment = Alignment.Center,
            ) {
                Text(stringResource(R.string.contacts_retry), style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Medium), color = colors.info)
            }
        }
    }
}

/**
 * The bar of the contact editor: a round cross on the left, the title, a round check on the right (filled when
 * the contact can be saved, a spinner while it saves).
 */
@Composable
internal fun SheetBar(
    title: String,
    closeLabel: String,
    confirmLabel: String,
    canConfirm: Boolean,
    busy: Boolean,
    onClose: () -> Unit,
    onConfirm: () -> Unit,
) {
    val colors = PlimailTheme.colors
    Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = Space.s8, vertical = Space.s4),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier.size(Size.touch).clip(CircleShape).background(colors.surface2)
                .border(1.dp, colors.line, CircleShape)
                .clickable(role = Role.Button, onClick = onClose).semantics { contentDescription = closeLabel },
            contentAlignment = Alignment.Center,
        ) { Icon(Symbols.Close, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp)) }
        Text(
            title,
            modifier = Modifier.weight(1f).padding(horizontal = Space.s4).semantics { heading() },
            style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center),
            color = colors.ink,
            maxLines = 1,
        )
        val enabled = canConfirm && !busy
        Box(
            modifier = Modifier.size(Size.touch).clip(CircleShape)
                .background(if (canConfirm) colors.primary else colors.surface2)
                .border(1.dp, if (canConfirm) colors.primary else colors.line, CircleShape)
                .clickable(enabled = enabled, role = Role.Button, onClick = onConfirm)
                .semantics { contentDescription = confirmLabel },
            contentAlignment = Alignment.Center,
        ) {
            if (busy) {
                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp, color = colors.onPrimary)
            } else {
                Icon(Symbols.Check, contentDescription = null, tint = if (canConfirm) colors.onPrimary else colors.ink3, modifier = Modifier.size(22.dp))
            }
        }
    }
}

/** The letters of the index, A to Z, all shown whatever the list holds. */
internal val IndexLetters: List<String> = ('A'..'Z').map { it.toString() }

/**
 * The letter a touch at [y] (from the top of the letters, [step] apart) jumps to: the one under the finger when
 * the list has contacts there, else the next one that has, else the list's last.
 */
internal fun indexTarget(y: Float, step: Float, available: List<String>): String? {
    if (available.isEmpty() || step <= 0f) return null
    val at = if (y <= 0f) 0 else (y / step).toInt().coerceAtMost(IndexLetters.lastIndex)
    return IndexLetters.drop(at).firstOrNull { it in available } ?: available.last()
}

private val IndexTop = 8.dp

/** Room kept below the letters for « Nouveau contact ». */
private val IndexBottom = 88.dp

/**
 * The letters down the right edge, spread over the height of the list (iOS AlphabetIndex): a touch or a drag on
 * one jumps the list to it (or to the next one that has contacts), with a tick each time the letter changes.
 * Hidden from accessibility services, which move through the letter headings instead.
 */
@Composable
internal fun AlphabetIndex(letters: List<String>, onJump: (String) -> Unit, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    val haptics = LocalHapticFeedback.current
    var current by remember { mutableStateOf<String?>(null) }
    val available by rememberUpdatedState(letters)
    val jump by rememberUpdatedState(onJump)
    BoxWithConstraints(modifier.fillMaxHeight()) {
        val step = ((maxHeight - IndexTop - IndexBottom) / IndexLetters.size).coerceIn(14.dp, 24.dp)
        val stepPx = with(LocalDensity.current) { step.toPx() }
        Column(
            modifier = Modifier.padding(top = IndexTop, end = 2.dp)
                .pointerInput(stepPx) {
                    fun pick(y: Float) {
                        val target = indexTarget(y, stepPx, available) ?: return
                        if (target == current) return
                        current = target
                        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        jump(target)
                    }
                    awaitEachGesture {
                        val down = awaitFirstDown()
                        down.consume()
                        pick(down.position.y)
                        drag(down.id) { change ->
                            change.consume()
                            pick(change.position.y)
                        }
                        current = null
                    }
                }
                .clearAndSetSemantics {},
        ) {
            IndexLetters.forEach { letter ->
                Box(Modifier.width(22.dp).height(step), contentAlignment = Alignment.Center) {
                    Text(
                        letter,
                        style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.SemiBold),
                        color = if (letter == current) colors.ink else colors.ink2,
                    )
                }
            }
        }
    }
}
