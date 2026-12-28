package io.selfhostr.plimail.core.designsystem

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs

// The signed-in shell of the iOS app (apps/ios/Plimail/Shell.swift, Components.swift): the bar of Courrier / Agenda /
// Contacts, the scroll that folds it, the floating button, the search capsule and the editors' header.

/**
 * What the shell shares with the screens inside it: the lists say they were scrolled down or up ([reportsScroll]),
 * and the bar, the floating button and each screen's own header follow. The badges of the bar live here too.
 */
@Stable
class ShellChrome {
    /** True while the user reads down a list, false once they scroll back up (or a tab changes). */
    var scrolledDown by mutableStateOf(false)

    /** Courrier's badge: the unread messages of the inboxes. */
    var unread by mutableIntStateOf(0)

    /** Agenda's badge: today's events. */
    var todayEvents by mutableIntStateOf(0)

    /** Messagerie's badge: the unread messages of every conversation, as the server counts them. */
    var chat by mutableIntStateOf(0)
}

/** The app provides one above the NavHost; previews and tests get a fresh one. */
val LocalShellChrome = staticCompositionLocalOf { ShellChrome() }

/** The ink on an account's colour or on a badge: dark in both themes, the chips being light colours. */
val OnAccent = Color(0xFF07080A)

/**
 * The fold of the iOS `ScrollReporter`: a move of 24 dp against the current state flips it, a list whose travel is
 * under [FOLD_FROM] (shown) or [UNFOLD_BELOW] (folded) never folds, and the top of the list always unfolds.
 */
internal class ShellScrollConnection(
    private val chrome: ShellChrome,
    private val density: Density,
    private val travel: () -> Float,
    private val atTop: () -> Boolean,
    /** False while [travel] is only an estimate (items not laid out yet): it may fold the bar in, never unfold it. */
    private val travelKnown: () -> Boolean = { true },
) : NestedScrollConnection {
    private var position = 0f
    private var anchor = 0f

    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource): Offset {
        // Content moving up under the finger is the reader going down.
        val delta = -consumed.y
        if (delta == 0f) return Offset.Zero
        position += delta
        update(delta > 0)
        return Offset.Zero
    }

    fun update(down: Boolean) {
        val px = density.density
        if (atTop()) {
            anchor = position
            if (chrome.scrolledDown) chrome.scrolledDown = false
            return
        }
        // A list barely taller than the screen does not fold the bar: hiding it grows the list, which shrinks the
        // travel to nothing, and the bar would come and go. Two thresholds, further apart than the bar is tall.
        // The unfold below 40 dp is a measure, not a guess: a mean of the visible items says "short" at the bottom of a
        // list of tall then small items, and the bar would fold then come back in the same pass.
        val estimated = chrome.scrolledDown && !travelKnown()
        val threshold = (if (chrome.scrolledDown) UNFOLD_BELOW else FOLD_FROM) * px
        if (!estimated && travel() < threshold) {
            anchor = position
            if (chrome.scrolledDown) chrome.scrolledDown = false
            return
        }
        if (down != chrome.scrolledDown) {
            if (abs(position - anchor) > FLIP * px) {
                chrome.scrolledDown = down
                anchor = position
            }
        } else {
            anchor = position
        }
    }

    companion object {
        const val FOLD_FROM = 240f
        const val UNFOLD_BELOW = 40f
        const val FLIP = 24f
    }
}

/** How far this list can scroll, estimated from the items laid out (their mean height for those that are not). */
fun LazyListState.travel(): Float {
    val info = layoutInfo
    val visible = info.visibleItemsInfo
    if (info.totalItemsCount == 0 || visible.isEmpty()) return 0f
    val mean = visible.sumOf { it.size }.toFloat() / visible.size
    val content = mean * info.totalItemsCount + info.mainAxisItemSpacing * (info.totalItemsCount - 1) +
        info.beforeContentPadding + info.afterContentPadding
    return content - info.viewportSize.height
}

/** True when every item is laid out (the first and the last are on screen), so [travel] is a measure, not a guess. */
internal fun LazyListState.travelIsExact(): Boolean {
    val info = layoutInfo
    val visible = info.visibleItemsInfo
    return visible.isEmpty() || (visible.first().index == 0 && visible.last().index == info.totalItemsCount - 1)
}

/**
 * Whatever the list does, the screen that shows it decides the bar: it comes back when the list can no longer
 * scroll (too short, emptied, filtered) and when the list leaves the screen, so a fold never outlives the list that
 * made it.
 */
@Composable
private fun UnfoldsWhenItCannotScroll(chrome: ShellChrome, cannotScroll: () -> Boolean) {
    LaunchedEffect(chrome) {
        snapshotFlow(cannotScroll).collect { if (it) chrome.scrolledDown = false }
    }
    DisposableEffect(chrome) { onDispose { chrome.scrolledDown = false } }
}

/** Tells the shell when this list moves down or up: the bar, the floating button and the header follow. */
@Composable
fun Modifier.reportsScroll(state: LazyListState): Modifier {
    val chrome = LocalShellChrome.current
    val density = LocalDensity.current
    val connection = remember(state, chrome, density) {
        ShellScrollConnection(
            chrome, density, travel = { state.travel() },
            atTop = { state.firstVisibleItemIndex == 0 && state.firstVisibleItemScrollOffset <= 8 * density.density },
            travelKnown = { state.travelIsExact() },
        )
    }
    UnfoldsWhenItCannotScroll(chrome) { !state.canScrollForward && !state.canScrollBackward }
    // Back at the top (a tap on the tab, a refresh): everything shows again.
    LaunchedEffect(state, chrome) {
        snapshotFlow { state.firstVisibleItemIndex == 0 && state.firstVisibleItemScrollOffset == 0 }
            .collect { top -> if (top) chrome.scrolledDown = false }
    }
    return nestedScroll(connection)
}

/** [reportsScroll] for a scrolling column. */
@Composable
fun Modifier.reportsScroll(state: ScrollState): Modifier {
    val chrome = LocalShellChrome.current
    val density = LocalDensity.current
    val connection = remember(state, chrome, density) {
        ShellScrollConnection(chrome, density, travel = { state.maxValue.toFloat() }, atTop = { state.value <= 8 * density.density })
    }
    UnfoldsWhenItCannotScroll(chrome) { !state.canScrollForward && !state.canScrollBackward }
    return nestedScroll(connection)
}

/** The chosen tab's capsule: #2a2e36 on the dark bar, the `selected` token on the light one. */
private val DarkBarCapsule = Color(0xFF2A2E36)

/**
 * The bottom bar of the signed-in app (iOS `ShellBar`): Courrier, Agenda, Messagerie in three equal columns, icons
 * only, the chosen one on a capsule, badges like Gmail's. It slides away while a list is read downward
 * ([ShellChrome.scrolledDown]) and comes back when it is scrolled up. Réglages is reached from the mailboxes,
 * Tâches from Réglages: they are not tabs any more.
 */
@Composable
fun MainTabBar(selected: MainTab, onSelect: (MainTab) -> Unit, modifier: Modifier = Modifier) {
    val chrome = LocalShellChrome.current
    val items = listOf(
        Triple(MainTab.Mail, Symbols.Mail to stringResource(R.string.tab_mail), chrome.unread),
        Triple(MainTab.Agenda, Symbols.CalendarToday to stringResource(R.string.tab_agenda), chrome.todayEvents),
        Triple(MainTab.Chat, Symbols.Chat to stringResource(R.string.tab_chat), chrome.chat),
    )
    // The bar is on the root of a tab, unfolded, whatever the screen before it left behind (a notification, a widget,
    // the back button, a tab with no list to scroll); only a list read downward on this screen folds it.
    DisposableEffect(chrome) {
        chrome.scrolledDown = false
        onDispose { chrome.scrolledDown = false }
    }
    AnimatedVisibility(
        visible = !chrome.scrolledDown,
        // The app's toast sits above the bar and follows it as it slides.
        modifier = modifier.holdsToastAbove(),
        enter = slideInVertically(tween(220, easing = FastOutSlowInEasing)) { it } + expandVertically(tween(220), expandFrom = Alignment.Top),
        exit = slideOutVertically(tween(220, easing = FastOutSlowInEasing)) { it } + shrinkVertically(tween(220), shrinkTowards = Alignment.Top),
    ) {
        ShellBar(items, selected, onSelect)
    }
}

@Composable
private fun ShellBar(items: List<Triple<MainTab, Pair<ImageVector, String>, Int>>, selected: MainTab, onSelect: (MainTab) -> Unit) {
    val colors = PlimailTheme.colors
    val capsule = if (colors == DarkColors) DarkBarCapsule else colors.selected
    Column(Modifier.fillMaxWidth().background(colors.surfaceRaised).navigationBarsPadding()) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(colors.line))
        Row(
            Modifier.fillMaxWidth().height(57.dp).padding(start = 8.dp, end = 8.dp, top = 2.dp).selectableGroup(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            items.forEach { (tab, look, badge) ->
                val (icon, label) = look
                val active = tab == selected
                // The whole column is the touch target, but the press ripple is drawn in the icon's capsule only
                // (the Material 3 navigation bar indicator), not over the column's square.
                val interaction = remember { MutableInteractionSource() }
                Box(
                    Modifier.weight(1f).heightIn(min = 56.dp)
                        .selectable(
                            selected = active,
                            interactionSource = interaction,
                            indication = null,
                            role = Role.Tab,
                            onClick = { onSelect(tab) },
                        )
                        .semantics {
                            contentDescription = label
                            if (badge > 0) stateDescription = badge.toString()
                        }
                        .testTag("tab-${tab.name.lowercase()}"),
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        Modifier.size(width = 72.dp, height = 40.dp).clip(CircleShape)
                            .background(if (active) capsule else Color.Transparent)
                            .indication(interaction, ripple()),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(icon, contentDescription = null, tint = if (active) colors.ink else colors.ink2, modifier = Modifier.size(26.dp))
                    }
                    if (badge > 0) {
                        Badge(badge, Modifier.align(Alignment.Center).offset(x = 36.dp - 4.dp, y = (-20).dp + 6.dp))
                    }
                }
            }
        }
    }
}

/** The count over a tab: 12 sp bold on the `info` capsule, ringed with the bar's colour. */
@Composable
private fun Badge(count: Int, modifier: Modifier = Modifier) {
    val colors = PlimailTheme.colors
    Box(
        modifier
            .heightIn(min = 20.dp).widthIn(min = 20.dp)
            .border(2.dp, colors.surfaceRaised, CircleShape)
            .padding(2.dp)
            .background(colors.info, CircleShape)
            .padding(horizontal = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            if (count > 99) "99+" else count.toString(),
            style = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Bold, lineHeight = 14.sp),
            color = OnAccent,
        )
    }
}

/**
 * The new-thing button at the bottom right ("Nouveau message", "Nouvel événement", "Nouveau contact"): a rounded
 * rectangle with its symbol and label. While the list scrolls down it shrinks, animated, to the 56 dp symbol alone;
 * scrolling back up brings the label back. Without a [title] it is the 56 dp square at all times.
 */
@Composable
fun FloatingButton(
    icon: ImageVector,
    title: String?,
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    expanded: Boolean? = null,
) {
    val colors = PlimailTheme.colors
    val chrome = LocalShellChrome.current
    val showsTitle = title != null && (expanded ?: !chrome.scrolledDown)
    val shape = RoundedCornerShape(18.dp)
    // While the app's toast is shown it takes the button's place (as on iOS): the button steps aside, untouchable.
    val toast = LocalToastSpace.current.shown
    val presence by animateFloatAsState(if (toast) 0f else 1f, tween(220), label = "fab")
    Row(
        modifier
            .graphicsLayer {
                alpha = presence
                scaleX = 0.85f + 0.15f * presence
                scaleY = 0.85f + 0.15f * presence
            }
            .then(if (toast) Modifier.clearAndSetSemantics {} else Modifier)
            .shadow(8.dp, shape, ambientColor = Color.Black.copy(alpha = 0.55f), spotColor = Color.Black.copy(alpha = 0.55f))
            .clip(shape)
            .background(colors.primary)
            .clickable(enabled = !toast, role = Role.Button, onClickLabel = label, onClick = onClick)
            .semantics { contentDescription = label }
            .height(56.dp)
            .padding(start = if (showsTitle) 16.dp else 17.dp, end = if (showsTitle) 20.dp else 17.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(22.dp))
        if (title != null) {
            AnimatedVisibility(
                visible = showsTitle,
                enter = expandHorizontally(tween(220)) + fadeIn(tween(220)),
                exit = shrinkHorizontally(tween(220)) + fadeOut(tween(220)),
            ) {
                Text(
                    title,
                    modifier = Modifier.padding(start = 10.dp),
                    style = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.SemiBold),
                    color = colors.onPrimary,
                    maxLines = 1,
                )
            }
        }
    }
}

/**
 * The one capsule at the top of Courrier and Contacts (iOS `SearchCapsule`, like Gmail's): 48 dp high on the 16
 * margins. At rest it holds the menu on the left (or a magnifier, [hasMenu] false) and the prompt, a tap anywhere
 * else opening the search; while [active], a back arrow takes the menu's place, the field is live and a cross
 * clears it. [trailing] sits at the right end at rest (an avatar, a button).
 */
@Composable
fun SearchCapsule(
    prompt: String,
    text: String,
    onTextChange: (String) -> Unit,
    active: Boolean,
    onMenu: () -> Unit,
    onOpen: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    menuLabel: String = stringResource(R.string.shell_mailboxes),
    hasMenu: Boolean = true,
    focusRequester: FocusRequester = remember { FocusRequester() },
    onSubmit: () -> Unit = {},
    trailing: (@Composable () -> Unit)? = null,
) {
    val colors = PlimailTheme.colors
    Row(
        modifier
            .padding(start = 16.dp, end = 16.dp, top = 4.dp)
            .fillMaxWidth()
            .height(48.dp)
            .clip(RoundedCornerShape(24.dp))
            .background(colors.surface2)
            .padding(end = if (active) 0.dp else 16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (active) {
            CapsuleIcon(Symbols.ArrowBack, stringResource(R.string.shell_back), colors.ink, onBack, Modifier.testTag("searchCancelButton"))
            Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (text.isEmpty()) Text(prompt, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1)
                val searchLabel = stringResource(R.string.shell_search)
                BasicTextField(
                    value = text,
                    onValueChange = onTextChange,
                    singleLine = true,
                    textStyle = TextStyle(fontSize = 16.sp, color = colors.ink),
                    cursorBrush = SolidColor(colors.ink),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, autoCorrectEnabled = false),
                    keyboardActions = KeyboardActions(onSearch = { onSubmit() }),
                    modifier = Modifier.fillMaxWidth().focusRequester(focusRequester).testTag("searchField")
                        .semantics { contentDescription = searchLabel },
                )
            }
            if (text.isNotEmpty()) CapsuleIcon(Symbols.Close, stringResource(R.string.shell_clear), colors.ink2, { onTextChange("") })
            LaunchedEffect(Unit) { runCatching { focusRequester.requestFocus() } }
        } else {
            if (hasMenu) {
                CapsuleIcon(Symbols.Menu, menuLabel, colors.ink, onMenu, Modifier.testTag("mailboxesButton"))
            } else {
                Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                    Icon(Symbols.Search, contentDescription = null, tint = colors.ink2, modifier = Modifier.size(22.dp))
                }
            }
            Box(
                Modifier.weight(1f).heightIn(min = 48.dp)
                    .clickable(role = Role.Button, onClickLabel = prompt, onClick = onOpen)
                    // Named by the whole prompt, which a large font cuts on screen.
                    .clearAndSetSemantics {
                        contentDescription = prompt
                        role = Role.Button
                        onClick(label = prompt) { onOpen(); true }
                        testTag = "searchButton"
                    },
                contentAlignment = Alignment.CenterStart,
            ) {
                Text(prompt, style = TextStyle(fontSize = 16.sp), color = colors.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            trailing?.invoke()
        }
    }
}

@Composable
private fun CapsuleIcon(icon: ImageVector, label: String, tint: Color, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Box(
        modifier.size(48.dp).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) { Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(24.dp)) }
}

/**
 * The bar at the top of the full-screen editors (a message, an event, a contact; iOS `EditorHeader`): the round
 * cross that closes on the left, the title in the middle, the filled round button that sends ([Symbols.ArrowUpward])
 * or saves ([Symbols.Check]) on the right, dimmed while [canConfirm] is false, a spinner while [busy].
 */
@Composable
fun EditorHeader(
    onClose: () -> Unit,
    confirmIcon: ImageVector,
    confirmLabel: String,
    canConfirm: Boolean,
    busy: Boolean,
    onConfirm: () -> Unit,
    modifier: Modifier = Modifier,
    title: String? = null,
    closeLabel: String = stringResource(R.string.shell_close),
    center: (@Composable () -> Unit)? = null,
) {
    val colors = PlimailTheme.colors
    Row(
        modifier.fillMaxWidth().padding(start = 6.dp, end = 6.dp, top = 10.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // 48 dp touch targets (the Android minimum) around the iOS 36 and 44 dp circles.
        Box(
            Modifier.size(48.dp).clickable(role = Role.Button, onClick = onClose)
                .semantics { contentDescription = closeLabel }.testTag("closeEditorButton"),
            contentAlignment = Alignment.Center,
        ) {
            Box(Modifier.size(36.dp).background(colors.surface2, CircleShape), contentAlignment = Alignment.Center) {
                Icon(Symbols.Close, contentDescription = null, tint = colors.ink, modifier = Modifier.size(20.dp))
            }
        }
        Spacer(Modifier.weight(1f))
        if (center != null) center() else if (title != null) EditorTitle(title)
        Spacer(Modifier.weight(1f))
        Box(
            Modifier.size(48.dp).clickable(enabled = canConfirm && !busy, role = Role.Button, onClick = onConfirm)
                .semantics { contentDescription = confirmLabel }.testTag("confirmEditorButton"),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier.size(44.dp).alpha(if (canConfirm) 1f else 0.4f).clip(CircleShape).background(colors.primary),
                contentAlignment = Alignment.Center,
            ) {
                if (busy) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = colors.onPrimary)
                } else {
                    Icon(confirmIcon, contentDescription = null, tint = colors.onPrimary, modifier = Modifier.size(22.dp))
                }
            }
        }
    }
}

/** The title in the middle of an editor's bar: 17 sp semibold. */
@Composable
fun EditorTitle(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.SemiBold),
        color = PlimailTheme.colors.ink,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.semantics { heading() },
    )
}

/** The large title of a tab or a page: 30 sp semibold, tightened. */
@Composable
fun ScreenTitle(text: String, modifier: Modifier = Modifier, size: Float = 30f) {
    Text(
        text,
        modifier = modifier.semantics { heading() },
        style = TextStyle(fontSize = size.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-0.3).sp),
        color = PlimailTheme.colors.ink,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
}
