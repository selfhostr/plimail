package io.selfhostr.plimail.core.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

/**
 * The sections of the bottom bar (Inbox.dc.html): Courrier, Agenda, Tâches (only when the user turned tasks on),
 * Contacts, Réglages, and the Assistant when the assistant is offered ([LocalAssistantAvailable]).
 */
enum class MainTab { Mail, Agenda, Tasks, Contacts, Assistant, Settings }

/**
 * Whether the assistant is turned on and configured for this user (`ai.getSettings`): the app provides it above
 * the NavHost. False hides its tab and its entry in the reader, so nothing of it shows until it can answer.
 */
val LocalAssistantAvailable = staticCompositionLocalOf { false }

/**
 * Whether the bottom bar shows « Tâches » (`tasksEnabled` of the preferences, off by default). The app provides
 * it above the NavHost, so no screen has to pass it to [MainTabBar].
 */
val LocalTasksTab = compositionLocalOf { false }

/** One entry of [PlimailTabBar]: its label comes from the calling module's strings; [selectedIcon] when current. */
data class TabItem(val tab: MainTab, val label: String, val icon: ImageVector, val selectedIcon: ImageVector = icon)

/** The bottom bar of the mobile mockups: icon over a 11 sp label, the current tab in `ink`, the others `ink2`. */
@Composable
fun PlimailTabBar(items: List<TabItem>, selected: MainTab, onSelect: (MainTab) -> Unit, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    Column(modifier.fillMaxWidth().background(colors.surface).navigationBarsPadding()) {
        HorizontalDivider(color = colors.line, thickness = 1.dp)
        Row(
            Modifier.fillMaxWidth().height(56.dp).padding(horizontal = Space.s4).selectableGroup(),
            horizontalArrangement = Arrangement.SpaceEvenly,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            items.forEach { item ->
                val current = item.tab == selected
                val tint = if (current) colors.ink else colors.ink2
                Column(
                    Modifier.weight(1f).heightIn(min = Size.touch)
                        .selectable(selected = current, role = Role.Tab, onClick = { onSelect(item.tab) }),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(Space.s2, Alignment.CenterVertically),
                ) {
                    Icon(if (current) item.selectedIcon else item.icon, contentDescription = null, tint = tint, modifier = Modifier.size(24.dp))
                    Text(
                        item.label,
                        style = TextStyle(fontSize = FontSize.xs, fontWeight = if (current) FontWeight.Medium else FontWeight.Normal),
                        color = tint,
                    )
                }
            }
        }
    }
}

/**
 * The bottom bar of the top-level screens (Courrier, Agenda, Tâches, Contacts, Réglages), the same on each: a
 * screen only says which tab it is.
 */
@Composable
fun MainTabBar(selected: MainTab, onSelect: (MainTab) -> Unit, modifier: Modifier = Modifier) {
    val assistant = LocalAssistantAvailable.current
    val tasks = LocalTasksTab.current
    val items = listOfNotNull(
        TabItem(MainTab.Mail, stringResource(R.string.tab_mail), Symbols.Mail, Symbols.MailFilled),
        TabItem(MainTab.Agenda, stringResource(R.string.tab_agenda), Symbols.CalendarMonth, Symbols.CalendarMonthFilled),
        if (tasks) TabItem(MainTab.Tasks, stringResource(R.string.tab_tasks), PlimailIcons.TaskCircle, PlimailIcons.TaskCircleFilled) else null,
        TabItem(MainTab.Contacts, stringResource(R.string.tab_contacts), Symbols.Person, Symbols.PersonFilled),
        if (assistant) TabItem(MainTab.Assistant, stringResource(R.string.tab_assistant), Symbols.Assistant) else null,
        TabItem(MainTab.Settings, stringResource(R.string.tab_settings), Symbols.Settings, Symbols.SettingsFilled),
    )
    PlimailTabBar(items, selected, onSelect, modifier)
}
