package io.selfhostr.plimail.feature.chat

import androidx.annotation.StringRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.DecorationPlayOnce
import io.selfhostr.plimail.core.designsystem.LocalDecorations
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import io.selfhostr.plimail.core.designsystem.ringHole

/** The name of a decoration, from the web's list; an id the app does not know is shown as it is. */
@StringRes
internal fun decorationNameRes(id: String): Int? = when (id) {
    "cuivre" -> R.string.decoration_name_cuivre
    "argent" -> R.string.decoration_name_argent
    "or" -> R.string.decoration_name_or
    "emeraude" -> R.string.decoration_name_emeraude
    "amethyste" -> R.string.decoration_name_amethyste
    "diamant" -> R.string.decoration_name_diamant
    "ocean" -> R.string.decoration_name_ocean
    "foudre" -> R.string.decoration_name_foudre
    "inferno" -> R.string.decoration_name_inferno
    "phenix" -> R.string.decoration_name_phenix
    "cyber" -> R.string.decoration_name_cyber
    "samourai" -> R.string.decoration_name_samourai
    "faucheuse" -> R.string.decoration_name_faucheuse
    "cosmos" -> R.string.decoration_name_cosmos
    "mythique" -> R.string.decoration_name_mythique
    else -> null
}

@Composable
private fun decorationName(id: String): String = decorationNameRes(id)?.let { stringResource(it) } ?: id

/** « Décoration »: the current one and a chevron; a tap opens the picker, which reads who wears what again. */
@Composable
internal fun DecorationRow(state: MyProfileState, ui: DecorationsUi, actions: ProfileActions) {
    val colors = PlimailTheme.colors
    var open by remember { mutableStateOf(false) }
    val current = state.mine.decoration?.let { decorationName(it) } ?: stringResource(R.string.decoration_none)
    Row(
        Modifier.fillMaxWidth().heightIn(min = Size.touch).clickable(role = Role.Button) {
            actions.openDecorations()
            open = true
        }.padding(horizontal = Space.s8, vertical = Space.s2).testTag("decorationRow"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s4),
    ) {
        Text(stringResource(R.string.decoration_row), style = TextStyle(fontSize = 15.sp), color = colors.ink, modifier = Modifier.weight(1f))
        Text(current, style = TextStyle(fontSize = 15.sp), color = colors.ink2, modifier = Modifier.testTag("decorationCurrent"))
        Icon(Symbols.ChevronRight, contentDescription = null, tint = colors.ink3, modifier = Modifier.size(20.dp))
    }
    if (open) DecorationPickerDialog(state, ui, actions) {
        open = false
        actions.dismissDecorationNotice()
    }
}

/**
 * The picker, as the web's: the available decorations around the user's own photo, « Aucune », the worn one marked.
 * One taken by someone else is greyed, with that person's photo and name when the user knows of them, « déjà prise » else.
 */
@Composable
internal fun DecorationPickerDialog(state: MyProfileState, ui: DecorationsUi, actions: ProfileActions, onClose: () -> Unit) {
    val colors = PlimailTheme.colors
    val mine = state.mine
    val cells = decorationCells(ui.available, mine.decoration, mine.userId, ui.members, ui.taken)
    AlertDialog(
        onDismissRequest = onClose,
        title = { Text(stringResource(R.string.decoration_title)) },
        text = {
            // The notice stays above the scrolling grid, so it is seen on a small screen.
            Column(Modifier.fillMaxWidth()) {
                when (val notice = ui.notice) {
                    null -> Unit
                    is DecorationNotice.JustTaken -> Text(
                        if (notice.name != null) stringResource(R.string.decoration_just_taken, notice.name) else stringResource(R.string.decoration_just_taken_unknown),
                        style = TextStyle(fontSize = 14.sp), color = colors.warningInk, modifier = Modifier.padding(bottom = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("decorationNotice"),
                    )
                    DecorationNotice.Failed -> Text(
                        stringResource(R.string.decoration_failed),
                        style = TextStyle(fontSize = 14.sp), color = colors.warningInk, modifier = Modifier.padding(bottom = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("decorationNotice"),
                    )
                }
                Column(Modifier.fillMaxWidth().heightIn(max = 420.dp).verticalScroll(rememberScrollState()).testTag("decorationPicker")) {
                    cells.chunked(COLUMNS).forEach { row ->
                        Row(Modifier.fillMaxWidth().padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            row.forEach { cell ->
                                DecorationCellView(cell, ui.version, state, !ui.busy) { actions.wearDecoration(cell.id) }
                            }
                            repeat(COLUMNS - row.size) { Box(Modifier.weight(1f)) }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onClose, modifier = Modifier.testTag("decorationClose")) { Text(stringResource(R.string.decoration_close)) } },
        dismissButton = {
            TextButton(onClick = { actions.wearDecoration(null) }, enabled = mine.decoration != null && !ui.busy, modifier = Modifier.testTag("decorationNone")) {
                Text(stringResource(R.string.decoration_none))
            }
        },
    )
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.DecorationCellView(
    cell: DecorationCell,
    version: String,
    state: MyProfileState,
    enabled: Boolean,
    onChoose: () -> Unit,
) {
    val colors = PlimailTheme.colors
    val taken = cell as? DecorationCell.Taken
    val name = decorationName(cell.id)
    val holder = taken?.holder
    val label = when {
        cell is DecorationCell.Mine -> stringResource(R.string.decoration_label_mine, name)
        holder != null -> stringResource(R.string.decoration_label_worn, name, holder.name)
        taken != null -> stringResource(R.string.decoration_label_taken, name)
        else -> name
    }
    val shape = RoundedCornerShape(14.dp)
    // A tap on a cell plays its animation once (the first composition plays nothing).
    var taps by remember { mutableIntStateOf(0) }
    Column(
        Modifier.weight(1f).clip(shape)
            .then(if (cell is DecorationCell.Mine) Modifier.border(2.dp, colors.info, shape) else Modifier)
            .clickable(enabled = taken == null && enabled, role = Role.RadioButton) {
                taps++
                onChoose()
            }
            .padding(vertical = 6.dp, horizontal = 2.dp)
            .semantics { contentDescription = label; selected = cell is DecorationCell.Mine; if (taken != null) disabled() }
            .testTag("decoration-${cell.id}"),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(Modifier.alpha(if (taken != null) 0.45f else 1f).clearAndSetSemantics {}) {
            when {
                holder != null -> DecorationStage(cell.id, version, STAGE, holder.photoUrl, initialOf(holder.name), plain = false)
                taken != null -> DecorationStage(cell.id, version, STAGE, null, "", plain = true)
                else -> DecorationStage(cell.id, version, STAGE, state.mine.photo, state.initial, plain = false, taps = taps)
            }
        }
        Text(
            name,
            style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.SemiBold), color = colors.ink, textAlign = TextAlign.Center,
            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.clearAndSetSemantics {},
        )
        if (taken != null) {
            Text(
                if (holder != null) stringResource(R.string.decoration_taken_by, holder.name) else stringResource(R.string.decoration_taken),
                style = TextStyle(fontSize = 11.sp), color = colors.ink2, textAlign = TextAlign.Center,
                maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.clearAndSetSemantics {},
            )
        }
    }
}

/** A photo (or initial, or a bare disc when [plain]) shrunk to its share, with the decoration drawn around it. */
@Composable
private fun DecorationStage(id: String, version: String, size: Dp, photoPath: String?, initial: String, plain: Boolean, taps: Int = 0) {
    val colors = PlimailTheme.colors
    val source = LocalDecorations.current
    // The ring takes the whole stage, the photo the hole of the ring: nothing overflows into the next cell.
    val frame by produceState<ImageBitmap?>(null, source, id, version) { value = source?.image(id, true, version) }
    val hole = ringHole(id)
    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        Box(
            Modifier.matchParentSize().graphicsLayer(scaleX = hole, scaleY = hole).clip(CircleShape)
                .background(if (plain) colors.ink3 else colors.selected),
            contentAlignment = Alignment.Center,
        ) {
            if (!plain) {
                Text(initial, style = TextStyle(fontSize = (size.value * 0.3f).sp, fontWeight = FontWeight.SemiBold), color = colors.ink)
                if (photoPath != null) ChatImage(photoPath, Modifier.matchParentSize(), maxPx = 256)
            }
        }
        frame?.let {
            // The still ring is hidden only while the animation (transparent) moves over it.
            var stillShown by remember { mutableStateOf(true) }
            Image(it, contentDescription = null, modifier = Modifier.fillMaxSize().graphicsLayer { alpha = if (stillShown) 1f else 0f }, contentScale = ContentScale.Fit)
            // After a tap only: the ring stays under it until it moves, so nothing blinks if the file does not come.
            if (taps > 0) DecorationPlayOnce(id, version, diameter = size, trigger = taps, onStill = { stillShown = it })
        }
    }
}

private const val COLUMNS = 3
private val STAGE = 76.dp
