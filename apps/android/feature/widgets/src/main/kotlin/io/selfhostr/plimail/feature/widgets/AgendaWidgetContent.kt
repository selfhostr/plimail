package io.selfhostr.plimail.feature.widgets

import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.LocalSize
import androidx.glance.action.Action
import androidx.glance.action.clickable
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.color.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ContentScale
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import java.time.Instant
import java.time.ZoneId
import kotlin.math.roundToInt

// The agenda widgets' faces, after the validated mockups and the iOS widgets (WidgetViews.swift): "Aujourd'hui"
// (the date in a disc, the next events as cards) and "Semaine" (seven columns with a bar per event, then the next
// events as cards). A dark ground in the dark and a light one in the light, fixed type sizes.

/** The mockups' colours, light and dark. */
internal object WidgetPalette {
    val background = ColorProvider(day = Color(0xFFFFFFFF), night = Color(0xFF161618))
    val ink = ColorProvider(day = Color(0xFF1C1C1E), night = Color(0xFFF4F5F7))

    /** Secondary text: the time under a card's title, the month. */
    val ink2 = ColorProvider(day = Color(0xFF5F5F66), night = Color(0xFFA1A1A8))

    /** Tertiary text: a weekday's letter over its column. */
    val ink3 = ColorProvider(day = Color(0xFF7C7C82), night = Color(0xFF8E8E93))

    /** A week column's track. */
    val line = ColorProvider(day = Color(0x0F000000), night = Color(0x0FFFFFFF))

    /** Coral: today's disc, an event under way. The mockups' #ff9a80 is too pale on white: the same coral, darker. */
    val accent = ColorProvider(day = Color(0xFFC64A2B), night = Color(0xFFFF9A80))

    /** A number on today's disc. */
    val onAccent = background
}

/** Above this width a widget draws its medium face (4 cells), under it the small one (2 cells). */
internal val MediumWidth = 250.dp

private val Padding = 12.dp
private const val CardRadius = 8f

/**
 * The widget: its face, or why there is nothing to show. A tap anywhere opens the Agenda. [hidden]: the user hides
 * the widgets' content (Réglages > Verrouillage), « Contenu masqué » instead of the events (iOS `NoticeView.hidden`).
 */
@Composable
fun AgendaWidgetContent(
    face: AgendaFace,
    state: AgendaWidgetStore.State,
    now: Long,
    zone: ZoneId,
    open: Action?,
    hidden: Boolean = false,
) {
    val size = LocalSize.current
    val inner = Area(size.width - Padding * 2, size.height - Padding * 2)
    val medium = size.width >= MediumWidth
    val root = GlanceModifier.fillMaxSize().appWidgetBackground().background(WidgetPalette.background).cornerRadius(22.dp)
        .padding(Padding)
    Box(if (open != null) root.clickable(open) else root) {
        val snapshot = state.snapshot
        when {
            snapshot == null -> Notice(LocalContext.current.getString(R.string.widget_open_app), LocalContext.current.getString(R.string.widget_sign_in))
            hidden -> Notice(LocalContext.current.getString(R.string.widget_hidden), LocalContext.current.getString(R.string.widget_hidden_detail))
            snapshot.events == null -> Notice(LocalContext.current.getString(R.string.widget_open_app), LocalContext.current.getString(R.string.widget_unread))
            face == AgendaFace.Today -> TodayFace(snapshot, state.filter, now, zone, medium, inner)
            else -> WeekFace(snapshot, state.filter, now, zone, medium, inner)
        }
    }
}

/** A size in dp, to draw the bitmaps at. */
internal data class Area(val width: Dp, val height: Dp)

@Composable
private fun px(value: Dp): Int {
    val density = LocalContext.current.resources.displayMetrics.density
    // Two pixels a dp are enough for a wash and for bars, and keep the widget's bitmaps small.
    return (value.value * minOf(density, 2f)).roundToInt().coerceAtLeast(1)
}

@Composable
private fun scale(): Float = minOf(LocalContext.current.resources.displayMetrics.density, 2f)

private fun style(size: TextUnit, color: ColorProvider, bold: Boolean = false) =
    TextStyle(color = color, fontSize = size, fontWeight = if (bold) FontWeight.Medium else FontWeight.Normal)

@Composable
private fun Notice(title: String, detail: String) {
    Column(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.Bottom) {
        Text(title, style = style(15.sp, WidgetPalette.ink, bold = true), maxLines = 2)
        Spacer(GlanceModifier.height(4.dp))
        Text(detail, style = style(12.sp, WidgetPalette.ink2), maxLines = 3)
    }
}

@Composable
private fun NothingPlanned(modifier: GlanceModifier) {
    val context = LocalContext.current
    Column(modifier, verticalAlignment = Alignment.CenterVertically) {
        Text(context.getString(R.string.widget_nothing), style = style(13.sp, WidgetPalette.ink, bold = true), maxLines = 1)
        Text(context.getString(R.string.widget_nothing_detail), style = style(11.sp, WidgetPalette.ink2), maxLines = 1)
    }
}

/** Today's day number on a coral disc. */
@Composable
private fun DateDisc(number: Int, diameter: Dp, size: TextUnit) {
    Box(GlanceModifier.size(diameter), contentAlignment = Alignment.Center) {
        Image(
            ImageProvider(R.drawable.widget_disc),
            contentDescription = null,
            modifier = GlanceModifier.fillMaxSize(),
            colorFilter = ColorFilter.tint(WidgetPalette.accent),
        )
        Text(number.toString(), style = style(size, WidgetPalette.onAccent, bold = true), maxLines = 1)
    }
}

/** An event's card: its title, and its time under it, on its calendars' colours. */
@Composable
private fun EventCard(item: AgendaItem, now: Long, zone: ZoneId, area: Area, modifier: GlanceModifier) {
    val words = AgendaWords(LocalContext.current.resources)
    val event = item.event
    val ground = WidgetBitmaps.card(item.colors, px(area.width), px(area.height), CardRadius * scale())
    Column(
        modifier.background(ImageProvider(ground), ContentScale.FillBounds).padding(horizontal = 8.dp, vertical = 3.dp)
            .semantics { contentDescription = words.card(item, now, zone) },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(words.title(event), style = style(13.sp, WidgetPalette.ink, bold = true), maxLines = 1)
        Text(
            words.cardLine(event, now, zone),
            style = style(11.sp, if (words.isUnderWay(event, now)) WidgetPalette.accent else WidgetPalette.ink2),
            maxLines = 1,
        )
    }
}

/** [slots] cards of the same size, top to bottom or side by side; the first ones when there are fewer events. */
@Composable
private fun CardStack(
    items: List<AgendaItem>,
    slots: Int,
    now: Long,
    zone: ZoneId,
    area: Area,
    modifier: GlanceModifier,
    horizontal: Boolean = false,
    spacing: Dp = 6.dp,
) {
    if (items.isEmpty()) {
        NothingPlanned(modifier)
        return
    }
    val card = if (horizontal) {
        Area((area.width - spacing * (slots - 1)) / slots, area.height)
    } else {
        Area(area.width, (area.height - spacing * (slots - 1)) / slots)
    }
    if (horizontal) {
        Row(modifier) {
            repeat(slots) { index ->
                if (index > 0) Spacer(GlanceModifier.width(spacing))
                val item = items.getOrNull(index)
                if (item != null) {
                    EventCard(item, now, zone, card, GlanceModifier.defaultWeight().fillMaxHeight())
                } else {
                    Spacer(GlanceModifier.defaultWeight())
                }
            }
        }
    } else {
        Column(modifier) {
            repeat(slots) { index ->
                if (index > 0) Spacer(GlanceModifier.height(spacing))
                val item = items.getOrNull(index)
                if (item != null) {
                    EventCard(item, now, zone, card, GlanceModifier.defaultWeight().fillMaxWidth())
                } else {
                    Spacer(GlanceModifier.defaultWeight())
                }
            }
        }
    }
}

// ---- Aujourd'hui ------------------------------------------------------------------------------------------

@Composable
private fun TodayFace(snapshot: AgendaSnapshot, filter: AgendaFilter, now: Long, zone: ZoneId, medium: Boolean, inner: Area) {
    val words = AgendaWords(LocalContext.current.resources)
    val today = Instant.ofEpochMilli(now).atZone(zone)
    val weekday = words.weekday(today)
    val month = words.month(today)
    val date = GlanceModifier.semantics { contentDescription = words.date(today) }
    if (medium) {
        // The date on the left, the next three events on the right.
        val left = 84.dp
        val gap = 12.dp
        Row(GlanceModifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
            Column(date.width(left).fillMaxHeight(), horizontalAlignment = Alignment.CenterHorizontally, verticalAlignment = Alignment.CenterVertically) {
                Text(weekday, style = style(13.sp, WidgetPalette.accent, bold = true), maxLines = 1)
                Spacer(GlanceModifier.height(4.dp))
                DateDisc(today.dayOfMonth, 56.dp, 26.sp)
                Spacer(GlanceModifier.height(4.dp))
                Text(month, style = style(12.sp, WidgetPalette.ink2), maxLines = 1)
            }
            Spacer(GlanceModifier.width(gap))
            CardStack(
                snapshot.agendaItems(now, filter, limit = 3), slots = 3, now = now, zone = zone,
                area = Area(inner.width - left - gap, inner.height), modifier = GlanceModifier.defaultWeight().fillMaxHeight(),
                spacing = 5.dp,
            )
        }
    } else {
        // The date over the next two events.
        val header = 32.dp
        val gap = 6.dp
        Column(GlanceModifier.fillMaxSize()) {
            Row(date, verticalAlignment = Alignment.CenterVertically) {
                DateDisc(today.dayOfMonth, header, 16.sp)
                Spacer(GlanceModifier.width(8.dp))
                Column {
                    Text(weekday, style = style(13.sp, WidgetPalette.accent, bold = true), maxLines = 1)
                    Text(month, style = style(11.sp, WidgetPalette.ink2), maxLines = 1)
                }
            }
            Spacer(GlanceModifier.height(gap))
            CardStack(
                snapshot.agendaItems(now, filter, limit = 2), slots = 2, now = now, zone = zone,
                area = Area(inner.width, inner.height - header - gap), modifier = GlanceModifier.defaultWeight().fillMaxWidth(),
            )
        }
    }
}

// ---- Semaine ----------------------------------------------------------------------------------------------

/** The height of the cards under the week. */
private val WeekCardHeight = 38.dp

@Composable
private fun WeekFace(snapshot: AgendaSnapshot, filter: AgendaFilter, now: Long, zone: ZoneId, medium: Boolean, inner: Area) {
    val items = snapshot.agendaItems(now, filter, limit = AgendaSnapshot.EVENT_LIMIT)
    val week = WeekLayout.layout(items, now, zone)
    val gap = 8.dp
    Column(GlanceModifier.fillMaxSize()) {
        WeekBars(week, now, zone, medium, Area(inner.width, inner.height - gap - WeekCardHeight), GlanceModifier.defaultWeight().fillMaxWidth())
        Spacer(GlanceModifier.height(gap))
        // Small: the next event. Medium: the next one and the one after it, side by side.
        val slots = if (medium) 2 else 1
        CardStack(
            items.take(slots), slots = slots, now = now, zone = zone, area = Area(inner.width, WeekCardHeight),
            modifier = GlanceModifier.fillMaxWidth().height(WeekCardHeight), horizontal = true,
        )
    }
}

/**
 * Seven columns, today first: a weekday over each, the all-day events in a strip, then a bar per timed event at
 * its hours ([WeekLayout]), the events at the same time side by side.
 */
@Composable
private fun WeekBars(week: WeekLayout, now: Long, zone: ZoneId, showsNumbers: Boolean, area: Area, modifier: GlanceModifier) {
    val words = AgendaWords(LocalContext.current.resources)
    val hasAllDay = week.days.any { it.allDay.isNotEmpty() }
    val spacing = if (showsNumbers) 6.dp else 3.dp
    val columnWidth = (area.width - spacing * (week.days.size - 1).coerceAtLeast(0)) / week.days.size.coerceAtLeast(1)
    val header = if (showsNumbers) 34.dp else 15.dp
    val strip = 4.dp
    val barsHeight = area.height - header - 3.dp - (if (hasAllDay) strip + 3.dp else 0.dp)
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    // A Glance row holds ten children at most: the gaps are the columns' padding, not spacers.
    Row(modifier) {
        week.days.forEach { day ->
            val isToday = day.day.toLocalDate() == today
            Column(
                GlanceModifier.defaultWeight().fillMaxHeight().padding(horizontal = spacing / 2)
                    .semantics { contentDescription = words.column(day) },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                DayHeader(day, isToday, showsNumbers)
                if (hasAllDay) {
                    Spacer(GlanceModifier.height(3.dp))
                    Image(
                        ImageProvider(WidgetBitmaps.allDay(day.allDay, px(columnWidth), px(strip), scale())),
                        contentDescription = null,
                        modifier = GlanceModifier.fillMaxWidth().height(strip),
                        contentScale = ContentScale.FillBounds,
                    )
                }
                Spacer(GlanceModifier.height(3.dp))
                Box(GlanceModifier.defaultWeight().fillMaxWidth().background(WidgetPalette.line).cornerRadius(3.dp)) {
                    if (day.bars.isNotEmpty()) {
                        Image(
                            ImageProvider(WidgetBitmaps.bars(day.bars, px(columnWidth), px(barsHeight), scale())),
                            contentDescription = null,
                            modifier = GlanceModifier.fillMaxSize(),
                            contentScale = ContentScale.FillBounds,
                        )
                    }
                }
            }
        }
    }
}

/** The weekday's letter; today's on the coral disc. Medium: the day's number under the letter, today's on the disc. */
@Composable
private fun DayHeader(day: WeekDay, isToday: Boolean, showsNumbers: Boolean) {
    val words = AgendaWords(LocalContext.current.resources)
    val letter = words.letter(day.day)
    if (showsNumbers) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(letter, style = style(9.sp, if (isToday) WidgetPalette.accent else WidgetPalette.ink3, bold = true), maxLines = 1)
            Spacer(GlanceModifier.height(1.dp))
            if (isToday) {
                DateDisc(day.day.dayOfMonth, 20.dp, 11.sp)
            } else {
                Box(GlanceModifier.size(20.dp), contentAlignment = Alignment.Center) {
                    Text(day.day.dayOfMonth.toString(), style = style(11.sp, WidgetPalette.ink, bold = true), maxLines = 1)
                }
            }
        }
    } else if (isToday) {
        Box(GlanceModifier.size(15.dp), contentAlignment = Alignment.Center) {
            Image(
                ImageProvider(R.drawable.widget_disc),
                contentDescription = null,
                modifier = GlanceModifier.fillMaxSize(),
                colorFilter = ColorFilter.tint(WidgetPalette.accent),
            )
            Text(letter, style = style(10.sp, WidgetPalette.onAccent, bold = true), maxLines = 1)
        }
    } else {
        Box(GlanceModifier.size(15.dp), contentAlignment = Alignment.Center) {
            Text(letter, style = style(10.sp, WidgetPalette.ink3, bold = true), maxLines = 1)
        }
    }
}
