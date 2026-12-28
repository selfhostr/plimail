package io.selfhostr.plimail.feature.settings

import io.selfhostr.plimail.core.ui.dateFormat
import io.selfhostr.plimail.core.ui.appLocale
import io.selfhostr.plimail.api.models.PushDevice
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import io.selfhostr.plimail.core.designsystem.FontSize
import io.selfhostr.plimail.core.designsystem.Radius
import io.selfhostr.plimail.core.designsystem.Space
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.foundation.layout.size
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.selfhostr.plimail.core.designsystem.FootNote
import io.selfhostr.plimail.core.designsystem.PlimailTheme
import java.time.OffsetDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

// ---- Apparence -------------------------------------------------------------------------------------------------

@Composable
fun AppearanceRoute(onBack: () -> Unit, viewModel: AppearanceViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val phone24 = android.text.format.DateFormat.is24HourFormat(androidx.compose.ui.platform.LocalContext.current)
    AppearanceScreen(state, phone24, onBack = onBack, onSelect = viewModel::select, onSelectTime = viewModel::select)
}

/** iOS AppearanceView: Système, Sombre or Clair, on this phone; then « Format de l'heure », kept in the account. */
@Composable
fun AppearanceScreen(
    state: AppearanceUiState,
    phone24: Boolean = true,
    onBack: () -> Unit,
    onSelect: (ThemeMode) -> Unit,
    onSelectTime: (TimeFormat) -> Unit = {},
) {
    SettingsSubScreen(stringResource(R.string.settings_appearance), onBack = onBack) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            IosCard {
                listOf(ThemeMode.System, ThemeMode.Dark, ThemeMode.Light).forEach { m ->
                    ChoiceRow(themeLabel(m), detail = null, selected = m == state.mode) { onSelect(m) }
                }
            }
            Text(
                stringResource(R.string.settings_time_format),
                modifier = Modifier.padding(top = 10.dp, start = 4.dp, end = 4.dp).semantics { heading() },
                style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold),
                color = PlimailTheme.colors.ink2,
            )
            IosCard {
                TimeFormat.entries.forEach { f ->
                    ChoiceRow(
                        stringResource(
                            when (f) {
                                TimeFormat.Auto -> R.string.settings_time_auto
                                TimeFormat.TwentyFourHour -> R.string.settings_time_24
                                TimeFormat.TwelveHour -> R.string.settings_time_12
                            },
                        ),
                        detail = f.example(phone24),
                        selected = f == state.timeFormat,
                        enabled = state.timeFormat != null,
                    ) { onSelectTime(f) }
                }
            }
            ErrorLine(state.error)
        }
    }
}

/** A choice of Apparence: title, its example in ink3, the check in `info`; 48 high, a line under it. */
@Composable
internal fun ChoiceRow(title: String, detail: String?, selected: Boolean, enabled: Boolean = true, onClick: () -> Unit) {
    val colors = PlimailTheme.colors
    Column(Modifier.fillMaxWidth().selectable(selected = selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 47.dp).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, modifier = Modifier.weight(1f), style = TextStyle(fontSize = 16.sp), color = colors.ink)
            if (detail != null) Text(detail, style = TextStyle(fontSize = 14.sp, fontFeatureSettings = "tnum"), color = colors.ink3)
            if (selected) {
                Icon(
                    SettingsIcons.Check,
                    contentDescription = stringResource(R.string.settings_selected),
                    modifier = Modifier.padding(start = 8.dp).size(18.dp),
                    tint = colors.info,
                )
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
    }
}

// ---- Appareils connectés ---------------------------------------------------------------------------------------

interface DevicesActions {
    fun back() {}
    fun retry() {}
    fun askRevoke(target: RevokeTarget) {}
    fun cancelRevoke() {}
    fun revoke() {}
}

@Composable
fun DevicesRoute(onBack: () -> Unit, viewModel: DevicesViewModel = hiltViewModel()) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    DevicesScreen(
        state,
        object : DevicesActions {
            override fun back() = onBack()
            override fun retry() = viewModel.load()
            override fun askRevoke(target: RevokeTarget) = viewModel.askRevoke(target)
            override fun cancelRevoke() = viewModel.cancelRevoke()
            override fun revoke() = viewModel.revoke()
        },
    )
}

/** Sessions et appareils: the apps signed in with a device token, then the browsers, then "Déconnecter les autres". */
@Composable
fun DevicesScreen(state: DevicesUiState, actions: DevicesActions) {
    val colors = PlimailTheme.colors
    SettingsSubScreen(stringResource(R.string.settings_devices), onBack = actions::back) {
        if (state.afterRefusal) Notice(stringResource(R.string.settings_sessions_after_refusal))
        ErrorLine(state.error.takeIf { state.loaded })
        if (!state.loaded) {
            LoadingOrError(state.loading, state.error, actions::retry)
        } else {
            if (state.devices.isNotEmpty()) {
                Section(stringResource(R.string.settings_sessions_apps)) {
                    state.devices.forEachIndexed { i, d ->
                        if (i > 0) GroupDivider()
                        RevocableRow(
                            label = d.name,
                            supporting = if (d.current) stringResource(R.string.settings_device_current) else seenLine(d.lastUsedAt, d.lastIp) ?: d.platform,
                            current = d.current,
                            revoking = state.revoking == d.id,
                            onRevoke = { actions.askRevoke(RevokeTarget.Device(d)) },
                        )
                    }
                }
            }
            if (state.sessions.isNotEmpty()) {
                Section(stringResource(R.string.settings_sessions_browsers)) {
                    state.sessions.forEachIndexed { i, s ->
                        if (i > 0) GroupDivider()
                        RevocableRow(
                            label = browserLabel(s.userAgent),
                            supporting = if (s.current) stringResource(R.string.settings_session_current) else seenLine(s.lastSeenAt, s.ip),
                            current = s.current,
                            revoking = state.revoking == s.id,
                            onRevoke = { actions.askRevoke(RevokeTarget.Session(s)) },
                        )
                    }
                }
            }
            if (state.pushDevices.isNotEmpty()) {
                Section(stringResource(R.string.settings_sessions_push)) {
                    state.pushDevices.forEachIndexed { i, d ->
                        val own = d.id == state.ownPushId
                        if (i > 0) GroupDivider()
                        RevocableRow(
                            label = pushLabel(d),
                            supporting = if (own) stringResource(R.string.settings_device_current) else pushSeenLine(d),
                            current = own,
                            revoking = state.revoking == d.id,
                            onRevoke = { actions.askRevoke(RevokeTarget.Push(d)) },
                            action = stringResource(R.string.settings_push_remove),
                        )
                    }
                }
            }
            SettingsGroup {
                SettingsRow(
                    stringResource(R.string.settings_sessions_revoke_others),
                    labelColor = if (state.hasOthers) colors.warningInk else colors.ink3,
                    onClick = if (state.hasOthers && state.revoking == null) ({ actions.askRevoke(RevokeTarget.Others) }) else null,
                    trailing = {
                        if (state.revoking == DevicesUiState.OTHERS) CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                    },
                )
            }
            state.revokedOthers?.let { n -> FootNote(pluralStringResource(R.plurals.settings_sessions_revoked, n, n)) }
        }
        FootNote(stringResource(R.string.settings_devices_note))
    }
    state.confirm?.let { target ->
        val (title, body) = when (target) {
            is RevokeTarget.Device -> stringResource(R.string.settings_device_revoke_title) to stringResource(R.string.settings_device_revoke_body, target.device.name)
            is RevokeTarget.Push -> stringResource(R.string.settings_push_remove_title) to stringResource(R.string.settings_push_remove_body, pushLabel(target.device))
            is RevokeTarget.Session -> stringResource(R.string.settings_session_revoke_title) to
                stringResource(R.string.settings_device_revoke_body, browserLabel(target.session.userAgent))
            RevokeTarget.Others -> stringResource(R.string.settings_sessions_revoke_others_title) to stringResource(R.string.settings_sessions_revoke_others_body)
        }
        AlertDialog(
            onDismissRequest = actions::cancelRevoke,
            title = { Text(title) },
            text = { Text(body) },
            confirmButton = { TextButton(onClick = actions::revoke) { Text(stringResource(R.string.settings_device_revoke), color = colors.warningInk) } },
            dismissButton = { TextButton(onClick = actions::cancelRevoke) { Text(stringResource(R.string.settings_cancel)) } },
        )
    }
}

/** A label over a group, as the section titles of the mockup. */
@Composable
internal fun Section(title: String, content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(Space.s4)) {
        Text(
            title.uppercase(appLocale()),
            modifier = Modifier.padding(horizontal = Space.s7).semantics { heading() },
            style = TextStyle(fontSize = FontSize.sm, fontWeight = FontWeight.SemiBold, letterSpacing = 0.4.sp),
            color = PlimailTheme.colors.ink3,
        )
        SettingsGroup(content)
    }
}

@Composable
private fun RevocableRow(
    label: String,
    supporting: String?,
    current: Boolean,
    revoking: Boolean,
    onRevoke: () -> Unit,
    action: String = stringResource(R.string.settings_device_revoke),
) {
    val colors = PlimailTheme.colors
    SettingsRow(
        label,
        supporting = supporting,
        supportingColor = if (current) colors.signal else null,
        onClick = if (current || revoking) null else onRevoke,
        trailing = {
            when {
                revoking -> CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                !current -> Text(action, color = colors.warningInk)
            }
        },
    )
}

/** The amber advisory line, as on the approval screen. */
@Composable
private fun Notice(text: String) {
    val colors = PlimailTheme.colors
    Text(
        text,
        modifier = Modifier.fillMaxWidth()
            .background(colors.advisory.copy(alpha = 0.1f), RoundedCornerShape(Radius.field))
            .padding(horizontal = Space.s7, vertical = Space.s6)
            .semantics { liveRegion = LiveRegionMode.Polite },
        style = TextStyle(fontSize = FontSize.md, lineHeight = 18.sp),
        color = colors.advisory,
    )
}

/** "Vu le 2 déc. 2026 · 203.0.113.7", or what is known of it. */
@Composable
private fun seenLine(at: String?, ip: String?): String? {
    val seen = at?.let { stringResource(R.string.settings_device_seen, formatDate(it)) }
    return listOfNotNull(seen, ip).joinToString(" · ").ifEmpty { null }
}

/** "Android · 1.4.0": the platform and the app version of a push install. */
@Composable
private fun pushLabel(d: PushDevice): String = listOf(platformName(d.platform.value), d.appVersion.takeIf { it.isNotBlank() }).filterNotNull().joinToString(" · ")

@Composable
private fun pushSeenLine(d: PushDevice): String? =
    d.lastPushAt?.let { stringResource(R.string.settings_push_last, formatDate(it)) }
        ?: stringResource(R.string.settings_push_added, formatDate(d.createdAt))

internal fun platformName(platform: String): String = when (platform) {
    "android" -> "Android"
    "ios" -> "iOS"
    else -> platform
}

@Composable
private fun browserLabel(userAgent: String?): String {
    val (browser, os) = describeUserAgent(userAgent)
    return when {
        browser != null && os != null -> stringResource(R.string.settings_session_browser_on, browser, os)
        else -> browser ?: os ?: stringResource(R.string.settings_session_browser_unknown)
    }
}

/**
 * The browser and system of a session from its sign-in `User-Agent`, by a short list of names (as the server
 * does for the QR requester). Only for the label: nothing here is verified.
 */
internal fun describeUserAgent(ua: String?): Pair<String?, String?> {
    if (ua.isNullOrBlank()) return null to null
    val browser = when {
        "Edg/" in ua || "EdgA/" in ua || "EdgiOS/" in ua -> "Edge"
        "OPR/" in ua || "Opera" in ua -> "Opera"
        "Vivaldi/" in ua -> "Vivaldi"
        "SamsungBrowser/" in ua -> "Samsung Internet"
        "Firefox/" in ua || "FxiOS/" in ua -> "Firefox"
        "Chrome/" in ua || "CriOS/" in ua || "Chromium/" in ua -> "Chrome"
        "Safari/" in ua && "Version/" in ua -> "Safari"
        else -> null
    }
    val os = when {
        "Windows" in ua -> "Windows"
        "Android" in ua -> "Android"
        "iPhone" in ua || "iPad" in ua || "iPod" in ua -> "iOS"
        "Mac OS X" in ua || "Macintosh" in ua -> "macOS"
        "CrOS" in ua -> "ChromeOS"
        "Linux" in ua -> "Linux"
        else -> null
    }
    return browser to os
}

/** `2026-12-03T10:00:00.000Z` as "3 déc. 2026"; the raw text if it does not parse. */
internal fun formatDate(iso: String): String = runCatching {
    OffsetDateTime.parse(iso).format(dateFormat("d MMM yyyy"))
}.getOrDefault(iso)
