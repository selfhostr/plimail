package io.selfhostr.plimail.feature.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Space

/** iOS `Card`: 14 corners, `surfaceRaised`, a `line` border, rows split by a line. */
@Composable
internal fun SettingsGroup(content: @Composable ColumnScope.() -> Unit) {
    val colors = PlimailTheme.colors
    Surface(
        shape = RoundedCornerShape(14.dp),
        color = colors.surfaceRaised,
        border = BorderStroke(1.dp, colors.line),
        modifier = Modifier.fillMaxWidth(),
    ) { Column(content = content) }
}

@Composable
internal fun GroupDivider() = HorizontalDivider(color = PlimailTheme.colors.line, thickness = 1.dp)

/** A row of a group: icon, label, value in grey, then a chevron when it opens a screen. 50 high at least. */
@Composable
internal fun SettingsRow(
    label: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    value: String? = null,
    supporting: String? = null,
    supportingMaxLines: Int = 2,
    supportingColor: androidx.compose.ui.graphics.Color? = null,
    labelColor: androidx.compose.ui.graphics.Color? = null,
    chevron: Boolean = false,
    role: Role = Role.Button,
    onClick: (() -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val colors = PlimailTheme.colors
    Row(
        modifier = modifier.fillMaxWidth().heightIn(min = 50.dp)
            .then(if (onClick != null) Modifier.clickable(role = role, onClick = onClick) else Modifier)
            .padding(horizontal = Space.s7, vertical = Space.s4),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Space.s6),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, modifier = Modifier.size(20.dp), tint = colors.inkSoft)
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
            Text(label, style = TextStyle(fontSize = FontSize.input), color = labelColor ?: colors.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (supporting != null) {
                Text(supporting, style = TextStyle(fontSize = FontSize.md), color = supportingColor ?: colors.ink2, maxLines = supportingMaxLines, overflow = TextOverflow.Ellipsis)
            }
        }
        if (value != null) Text(value, style = TextStyle(fontSize = FontSize.base), color = colors.ink2, maxLines = 1)
        trailing?.invoke(this)
        if (chevron) Icon(SettingsIcons.Chevron, contentDescription = null, modifier = Modifier.size(16.dp), tint = colors.ink3)
    }
}

/**
 * A screen under Réglages (iOS `SettingsPage`): the inline bar (back chevron, the title centred in 17 semibold,
 * an action on the right), then the groups on the canvas, 16 around and between them.
 */
@Composable
internal fun SettingsSubScreen(
    title: String,
    onBack: () -> Unit,
    action: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val colors = PlimailTheme.colors
    Surface(modifier = Modifier.fillMaxSize(), color = colors.canvas) {
        Column(modifier = Modifier.fillMaxSize().statusBarsPadding()) {
            TitleBar(title, onBack, action)
            Column(
                modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                content()
                Spacer(Modifier.navigationBarsPadding())
            }
        }
    }
}

/**
 * Back, the title and the action of a page. The title is in the middle when there is room beside a wide action (« Enregistrer »
 * at a large text size), else between the two, else on a line of its own under them: never under a button, never cut.
 */
@Composable
private fun TitleBar(title: String, onBack: () -> Unit, action: (@Composable () -> Unit)?) {
    Layout(
        content = {
            Box { BackButton(onBack) }
            Text(
                title,
                modifier = Modifier.semantics { heading() },
                style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
                color = PlimailTheme.colors.ink,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
            )
            Box { action?.invoke() }
        },
        modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
    ) { (backBox, titleText, actionBox), constraints ->
        val width = constraints.maxWidth
        val loose = constraints.copy(minWidth = 0, minHeight = 0)
        val back = backBox.measure(loose)
        val end = actionBox.measure(loose)
        val gap = 8.dp.roundToPx()
        val left = back.width + gap
        val between = width - left - end.width - gap
        val wanted = titleText.maxIntrinsicWidth(Constraints.Infinity)
        // Two lines at most between them, and no word cut in two.
        val beside = between > 0 && titleText.minIntrinsicWidth(Constraints.Infinity) <= between && wanted <= between * 17 / 10
        val text = titleText.measure(loose.copy(maxWidth = if (beside) between else width - gap * 2))
        val bar = maxOf(44.dp.roundToPx(), back.height, end.height, if (beside) text.height else 0)
        layout(width, if (beside) bar else bar + text.height + gap) {
            back.place(0, (bar - back.height) / 2)
            end.place(width - end.width, (bar - end.height) / 2)
            if (beside) {
                text.place(((width - text.width) / 2).coerceIn(left, left + between - text.width), (bar - text.height) / 2)
            } else {
                text.place((width - text.width) / 2, bar)
            }
        }
    }
}

/** Loading, or the error with "Réessayer", in place of a screen's groups. */
@Composable
internal fun LoadingOrError(loading: Boolean, error: SettingsError?, retry: () -> Unit) {
    Box(modifier = Modifier.fillMaxWidth().padding(vertical = Space.s12), contentAlignment = Alignment.Center) {
        if (loading) {
            CircularProgressIndicator(modifier = Modifier.size(28.dp), strokeWidth = 2.dp)
        } else if (error != null) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(Space.s4)) {
                FootNote(stringResource(error.message), center = true)
                TextButton(onClick = retry) { Text(stringResource(R.string.settings_retry)) }
            }
        }
    }
}

@Composable
internal fun ErrorLine(error: SettingsError?, detail: String? = null) {
    if (error != null) Text(detail ?: stringResource(error.message), style = TextStyle(fontSize = FontSize.md), color = PlimailTheme.colors.warningInk)
}
