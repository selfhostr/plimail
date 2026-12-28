package io.selfhostr.plimail.feature.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Checkbox
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.lifecycleScope
import dagger.hilt.android.EntryPointAccessors
import io.selfhostr.plimail.core.auth.AuthState
import io.selfhostr.plimail.core.designsystem.EditorHeader
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import io.selfhostr.plimail.core.designsystem.Size
import io.selfhostr.plimail.core.designsystem.Space
import io.selfhostr.plimail.core.designsystem.Symbols
import kotlinx.coroutines.launch
import androidx.compose.ui.graphics.Color as ComposeColor

/**
 * The configuration of an agenda widget, opened by the launcher when it is added or edited (as the iOS widgets'
 * intent): every account or some ("Tous", "Certains"), and the calendars as boxes to tick, the ones shared with the
 * user in their own section. None ticked: every calendar of the accounts chosen, and the shared ones.
 */
class AgendaWidgetConfigureActivity : ComponentActivity() {
    private var config by mutableStateOf(WidgetConfig())

    /** Resumed with the app unlocked. */
    private var open by mutableStateOf(false)

    private val deps by lazy { EntryPointAccessors.fromApplication(applicationContext, AgendaWidgetEntryPoint::class.java) }
    private val lock get() = deps.appLock()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // Any app can open this screen: until Android 12, an extra of a class this one does not have makes any reading throw.
        val appWidgetId = runCatching { intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID) }
            .getOrDefault(AppWidgetManager.INVALID_APPWIDGET_ID)
        val result = Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
        // Backed out: the widget is not added (or, edited, keeps its configuration).
        setResult(Activity.RESULT_CANCELED, result)
        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }
        // As MainActivity: out of screenshots and of the recents with a PIN.
        if (lock.secureNow()) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        val store = AgendaWidgetStore(this)
        val known = store.snapshot()?.calendars
        config = WidgetConfig.of(store.filter(appWidgetId), known, loading = known == null)
        readCalendars(known)
        setContent {
            PlimailTheme(dark = isSystemInDarkTheme()) {
                if (open) AgendaWidgetConfigScreen(
                    config,
                    onChange = { config = it },
                    onCancel = { finish() },
                    onSave = {
                        store.setFilter(appWidgetId, config.filter)
                        setResult(Activity.RESULT_OK, result)
                        lifecycleScope.launch {
                            AgendaWidgets.drawAll(applicationContext)
                            finish()
                        }
                    },
                )
            }
        }
    }

    /**
     * The accounts and the calendars show only with the app unlocked. The lock is decided when the app comes to the front,
     * this screen included (ProcessLifecycleOwner's start), so just before here, at each return.
     */
    override fun onResume() {
        super.onResume()
        if (isFinishing) return
        if (lock.locked.value) {
            Toast.makeText(this, R.string.widget_config_locked, Toast.LENGTH_LONG).show()
            finish()
        } else {
            open = true
        }
    }

    /** The calendars as the server has them now; those last read while it cannot be reached. */
    private fun readCalendars(known: List<WidgetCalendar>?) {
        if (deps.sessions().state.value !is AuthState.SignedIn) {
            config = config.copy(loading = false)
            return
        }
        lifecycleScope.launch {
            val fresh = runCatching { AgendaSnapshotReader(deps.calendarApi()).calendars() }.getOrNull()
            config = config.copy(calendars = fresh ?: known, loading = false)
            // The widgets read the events too, with the calendars the configuration now offers.
            AgendaWidgets.refresh(applicationContext)
        }
    }
}

/** What the configuration shows and what it chose. */
data class WidgetConfig(
    /** The calendars to tick; null while they could not be read. */
    val calendars: List<WidgetCalendar>? = null,
    val loading: Boolean = false,
    /** "Certains": only the accounts in [accounts]. */
    val someAccounts: Boolean = false,
    val accounts: Set<String> = emptySet(),
    val ticked: Set<String> = emptySet(),
) {
    val filter: AgendaFilter get() = AgendaFilter(accountIds = if (someAccounts) accounts else null, calendarIds = ticked.ifEmpty { null })

    /** "Certains" with no account would show nothing. */
    val canSave: Boolean get() = !someAccounts || accounts.isNotEmpty()

    /** The CalDAV accounts of the calendars, in their order, with their name; a shared calendar has none. */
    val accountChoices: List<Pair<String, String>>
        get() = calendars.orEmpty().filter { !it.shared && it.accountId != null }
            .distinctBy { it.accountId!!.lowercase() }
            .map { it.accountId!! to (it.accountName ?: it.accountId) }

    /** One section per account in the order they come (title, calendars), then the shared ones apart. */
    val sections: List<Pair<String, List<WidgetCalendar>>>
        get() = accountChoices.map { (id, name) ->
            name to calendars.orEmpty().filter { !it.shared && it.accountId.equals(id, ignoreCase = true) }
        }

    val shared: List<WidgetCalendar> get() = calendars.orEmpty().filter { it.shared }

    fun toggleAccount(id: String) = copy(accounts = if (id in accounts) accounts - id else accounts + id)

    fun toggleCalendar(id: String) = copy(ticked = if (id in ticked) ticked - id else ticked + id)

    companion object {
        fun of(filter: AgendaFilter, calendars: List<WidgetCalendar>?, loading: Boolean) = WidgetConfig(
            calendars = calendars,
            loading = loading,
            someAccounts = filter.accountIds != null,
            accounts = filter.accountIds.orEmpty(),
            ticked = filter.calendarIds.orEmpty(),
        )
    }
}

@Composable
fun AgendaWidgetConfigScreen(config: WidgetConfig, onChange: (WidgetConfig) -> Unit, onCancel: () -> Unit, onSave: () -> Unit) {
    val colors = PlimailTheme.colors
    Surface(color = colors.surface, modifier = Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().safeDrawingPadding()) {
            EditorHeader(
                onClose = onCancel,
                confirmIcon = Symbols.Check,
                confirmLabel = stringResource(R.string.widget_config_save),
                canConfirm = config.canSave,
                busy = false,
                onConfirm = onSave,
                title = stringResource(R.string.widget_config_title),
                closeLabel = stringResource(R.string.widget_config_cancel),
            )
            LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(Space.s1)) {
                item { SectionTitle(stringResource(R.string.widget_config_accounts)) }
                item {
                    ChoiceRow(stringResource(R.string.widget_config_all), selected = !config.someAccounts) {
                        onChange(config.copy(someAccounts = false))
                    }
                }
                item {
                    ChoiceRow(stringResource(R.string.widget_config_some), selected = config.someAccounts) {
                        onChange(config.copy(someAccounts = true))
                    }
                }
                if (config.someAccounts) {
                    config.accountChoices.forEach { (id, name) ->
                        item(key = "account-$id") {
                            TickRow(name, null, null, checked = id in config.accounts, indent = true) { onChange(config.toggleAccount(id)) }
                        }
                    }
                    if (!config.canSave) item { Note(stringResource(R.string.widget_config_no_account)) }
                }
                item { SectionTitle(stringResource(R.string.widget_config_calendars)) }
                when {
                    config.calendars == null && config.loading -> item { Note(stringResource(R.string.widget_config_loading)) }
                    config.calendars == null -> item { Note(stringResource(R.string.widget_config_none)) }
                    else -> {
                        item { Note(stringResource(R.string.widget_config_calendars_note)) }
                        config.sections.forEach { (title, calendars) ->
                            item(key = "section-$title") { SubTitle(title) }
                            calendars.forEach { calendar ->
                                item(key = "calendar-${calendar.id}") {
                                    TickRow(calendar.name, null, calendar.color, checked = calendar.id in config.ticked) {
                                        onChange(config.toggleCalendar(calendar.id))
                                    }
                                }
                            }
                        }
                        if (config.shared.isNotEmpty()) {
                            item(key = "shared") { SectionTitle(stringResource(R.string.widget_config_shared)) }
                            config.shared.forEach { calendar ->
                                item(key = "shared-${calendar.id}") {
                                    TickRow(calendar.name, calendar.owner, calendar.color, checked = calendar.id in config.ticked) {
                                        onChange(config.toggleCalendar(calendar.id))
                                    }
                                }
                            }
                        }
                    }
                }
                item { Spacer(Modifier.size(Space.s12)) }
            }
        }
    }
}

@Composable
private fun SectionTitle(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = FontSize.lg, fontWeight = FontWeight.SemiBold),
        color = PlimailTheme.colors.ink,
        modifier = Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s10, bottom = Space.s2).semantics { heading() },
    )
}

@Composable
private fun SubTitle(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = FontSize.md, fontWeight = FontWeight.Medium),
        color = PlimailTheme.colors.ink2,
        modifier = Modifier.padding(start = Space.s8, end = Space.s8, top = Space.s6).semantics { heading() },
    )
}

@Composable
private fun Note(text: String) {
    FootNote(text, Modifier.padding(horizontal = Space.s8, vertical = Space.s2))
}

@Composable
private fun ChoiceRow(text: String, selected: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = Size.touch).selectable(selected, role = Role.RadioButton, onClick = onClick)
            .padding(horizontal = Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = null)
        Spacer(Modifier.size(Space.s5))
        Text(text, style = TextStyle(fontSize = FontSize.input), color = PlimailTheme.colors.ink)
    }
}

@Composable
private fun TickRow(text: String, detail: String?, color: String?, checked: Boolean, indent: Boolean = false, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = Size.touch).toggleable(checked, role = Role.Checkbox, onValueChange = { onClick() })
            .padding(start = if (indent) Space.s12 + Space.s6 else Space.s6, end = Space.s6),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = checked, onCheckedChange = null)
        Spacer(Modifier.size(Space.s5))
        if (color != null) {
            Box(Modifier.size(10.dp).background(ComposeColor(WidgetBitmaps.color(color)), CircleShape))
            Spacer(Modifier.size(Space.s5))
        }
        Column(Modifier.weight(1f)) {
            Text(text, style = TextStyle(fontSize = FontSize.input), color = PlimailTheme.colors.ink, maxLines = 1)
            if (detail != null) Text(detail, style = TextStyle(fontSize = FontSize.sm), color = PlimailTheme.colors.ink2, maxLines = 1)
        }
    }
}
