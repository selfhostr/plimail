package io.selfhostr.plimail.feature.widgets

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Nested
import org.junit.jupiter.api.Test
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import kotlin.math.abs

/** The same cases as the iOS widgets' (WidgetAgendaCardsTests.swift). */
class AgendaCardsTest {
    @Nested
    inner class Duplicates {
        @Test
        fun theSameTitleStartAndEndAreOneCardInBothColours() {
            val items = AgendaItem.merging(
                listOf(
                    event("a", "Dîner chez Léa", calendar = HOME, from = at(0, 19.0), to = at(0, 22.0)),
                    event("b", " diner  chez LÉA", calendar = FAMILY, from = at(0, 19.0), to = at(0, 22.0)),
                ),
            )
            assertEquals(listOf("a"), items.map { it.id })
            assertEquals(listOf("#2fd17c", "#7da9ff"), items[0].colors)
            assertEquals(listOf(HOME, FAMILY), items[0].calendarIds)
        }

        @Test
        fun anotherEndAnotherStartOrAnotherTitleAreTwoCards() {
            val items = AgendaItem.merging(
                listOf(
                    event("a", "Sport", calendar = HOME, from = at(0, 18.0), to = at(0, 19.0)),
                    event("b", "Sport", calendar = FAMILY, from = at(0, 18.0), to = at(0, 19.5)),
                    event("c", "Sport", calendar = OFFICE, from = at(1, 18.0), to = at(1, 19.0)),
                    event("d", "Course", calendar = OFFICE, from = at(0, 18.0), to = at(0, 19.0)),
                ),
            )
            assertEquals(listOf("a", "b", "c", "d"), items.map { it.id })
        }

        @Test
        fun anAllDayEventAndATimedOneAreTwoCards() {
            val items = AgendaItem.merging(
                listOf(
                    event("a", "Congé", calendar = HOME, from = at(0, 0.0), to = at(1, 0.0), allDay = true),
                    event("b", "Congé", calendar = OFFICE, from = at(0, 0.0), to = at(1, 0.0)),
                ),
            )
            assertEquals(2, items.size)
        }

        @Test
        fun twoAlikeEventsOfOneCalendarStayTwo() {
            val items = AgendaItem.merging(
                listOf(
                    event("a", "Garde", calendar = HOME, from = at(0, 8.0), to = at(0, 12.0)),
                    event("b", "Garde", calendar = HOME, from = at(0, 8.0), to = at(0, 12.0)),
                    event("c", "Garde", calendar = FAMILY, from = at(0, 8.0), to = at(0, 12.0)),
                ),
            )
            // The third joins the first card, the second keeps its own.
            assertEquals(listOf("a", "b"), items.map { it.id })
            assertEquals(listOf(HOME, FAMILY), items[0].calendarIds)
            assertEquals(listOf(HOME), items[1].calendarIds)
        }

        @Test
        fun oneColourOnceAndTwoAtMost() {
            val copy = event("b", "Réunion", calendar = "same", from = at(0, 9.0), to = at(0, 10.0)).copy(color = "#2FD17C")
            val items = AgendaItem.merging(
                listOf(
                    event("a", "Réunion", calendar = HOME, from = at(0, 9.0), to = at(0, 10.0)),
                    copy,
                    event("c", "Réunion", calendar = OFFICE, from = at(0, 9.0), to = at(0, 10.0)),
                    event("d", "Réunion", calendar = COLLEAGUE, from = at(0, 9.0), to = at(0, 10.0)),
                ),
            )
            assertEquals(1, items.size)
            assertEquals(listOf("#2fd17c", "#f2b033"), items[0].colors)
            assertEquals(4, items[0].calendarIds.size)
        }

        @Test
        fun theWidgetListsEachCardOnceByStart() {
            val shot = AgendaSnapshot(
                updatedAt = at(0, 8.0),
                events = listOf(
                    event("c", "Sport", calendar = HOME, from = at(0, 18.0), to = at(0, 19.0)),
                    event("a", "Point", calendar = OFFICE, from = at(0, 9.0), to = at(0, 10.0)),
                    event("b", "Point", calendar = COLLEAGUE, from = at(0, 9.0), to = at(0, 10.0)),
                ),
                calendars = calendars,
            )
            val items = shot.agendaItems(at(0, 8.0), limit = 5)
            assertEquals(2, items.size)
            assertEquals(2, items.first().colors.size)
            assertEquals("c", items.last().id)
            assertEquals(1, shot.agendaItems(at(0, 8.0), limit = 1).size)
        }

        @Test
        fun aPastEventIsLeftOutAndOneUnderWayKept() {
            val shot = AgendaSnapshot(
                updatedAt = at(0, 10.0),
                events = listOf(
                    event("past", calendar = HOME, from = at(0, 8.0), to = at(0, 9.0)),
                    event("now", calendar = HOME, from = at(0, 9.5), to = at(0, 11.0)),
                ),
                calendars = calendars,
            )
            assertEquals(listOf("now"), shot.agendaItems(at(0, 10.0), limit = 5).map { it.id })
        }
    }

    @Nested
    inner class Configuration {
        private val shot = AgendaSnapshot(
            updatedAt = at(0, 8.0),
            events = listOf(
                event("home", calendar = HOME, from = at(0, 9.0), to = at(0, 10.0)),
                event("family", calendar = FAMILY, from = at(0, 10.0), to = at(0, 11.0)),
                event("office", calendar = OFFICE, from = at(0, 11.0), to = at(0, 12.0)),
                event("shared", calendar = COLLEAGUE, from = at(0, 12.0), to = at(0, 13.0)),
                event("old", calendar = null, from = at(0, 13.0), to = at(0, 14.0)),
            ),
            calendars = calendars,
        )

        private fun shown(filter: AgendaFilter) = shot.agendaItems(at(0, 8.0), filter, limit = 10).map { it.id }

        @Test
        fun everythingShowsEveryCalendar() {
            assertEquals(listOf("home", "family", "office", "shared", "old"), shown(AgendaFilter.Everything))
            assertEquals(shown(AgendaFilter.Everything), shown(AgendaFilter(accountIds = null, calendarIds = emptySet())))
        }

        @Test
        fun someAccountsShowTheirCalendarsAndTheSharedOnes() {
            assertEquals(listOf("home", "family", "shared"), shown(AgendaFilter(accountIds = setOf(PERSONAL.uppercase()))))
        }

        @Test
        fun tickedCalendarsAreTheOnlyOnesShown() {
            assertEquals(listOf("family", "shared"), shown(AgendaFilter(calendarIds = setOf(FAMILY, COLLEAGUE))))
        }

        @Test
        fun aTickedCalendarOfAnAccountNotChosenStaysHidden() {
            assertEquals(listOf("home", "shared"), shown(AgendaFilter(setOf(PERSONAL), setOf(HOME, OFFICE, COLLEAGUE))))
        }

        @Test
        fun noAccountChosenLeavesTheSharedCalendarsOnly() {
            assertEquals(listOf("shared"), shown(AgendaFilter(accountIds = emptySet())))
        }

        @Test
        fun theConfigurationOffersTheAccountsThenTheSharedCalendarsApart() {
            val config = WidgetConfig.of(AgendaFilter(setOf(WORK), setOf(OFFICE)), calendars, loading = false)
            assertEquals(listOf(PERSONAL to "Personnel", WORK to "Travail"), config.accountChoices)
            assertEquals(listOf("Personnel" to listOf("Maison", "Famille"), "Travail" to listOf("Bureau")), config.sections.map { (t, c) -> t to c.map { it.name } })
            assertEquals(listOf("Sophie"), config.shared.map { it.name })
            assertEquals(AgendaFilter(setOf(WORK), setOf(OFFICE)), config.filter)
            assertEquals(AgendaFilter.Everything, config.copy(someAccounts = false, ticked = emptySet()).filter)
            assertTrue(!config.copy(accounts = emptySet()).canSave)
        }
    }

    @Nested
    inner class Week {
        private fun layout(items: List<AgendaItem>, from: Long, minimumHeight: Double = 0.08, maxLanes: Int = 3) =
            WeekLayout.layout(items, from, UTC, minimumHeight = minimumHeight, maxLanes = maxLanes)

        private fun close(a: Double, b: Double) = assertTrue(abs(a - b) < 1e-9, "$a != $b")

        @Test
        fun sevenColumnsFromTodayOverEightToTwentyByDefault() {
            val week = layout(emptyList(), at(2, 15.0))
            assertEquals(7, week.days.size)
            assertEquals(at(2, 0.0), week.days.first().day.toInstant().toEpochMilli())
            assertEquals(at(8, 0.0), week.days.last().day.toInstant().toEpochMilli())
            assertEquals(8 to 20, week.firstHour to week.lastHour)
        }

        @Test
        fun aBarSitsAtItsHoursInItsDay() {
            val week = layout(listOf(item("a", at(1, 9.0), at(1, 11.0))), at(0, 7.0))
            assertTrue(week.days[0].bars.isEmpty())
            val bar = week.days[1].bars.single()
            close(1.0 / 12, bar.top)
            close(2.0 / 12, bar.height)
            assertEquals(0 to 1, bar.lane to bar.lanes)
        }

        @Test
        fun theHoursWidenToTheEarliestStartAndTheLatestEnd() {
            val week = layout(listOf(item("early", at(0, 6.5), at(0, 7.5)), item("late", at(3, 21.0), at(3, 22.25))), at(0, 6.0))
            assertEquals(6 to 23, week.firstHour to week.lastHour)
            close(0.5 / 17, week.days[0].bars[0].top)
        }

        @Test
        fun aShortEventKeepsTheMinimumHeightAndStaysInTheColumn() {
            val week = layout(listOf(item("call", at(0, 12.0), at(0, 12.1)), item("late", at(0, 19.9), at(0, 20.0))), at(0, 8.0), minimumHeight = 0.1)
            val bars = week.days[0].bars
            assertEquals(listOf(0.1, 0.1), bars.map { it.height })
            close(1.0, bars.last().top + bars.last().height)
        }

        @Test
        fun overlappingEventsShareTheWidthAndTheOthersKeepIt() {
            val week = layout(
                listOf(item("a", at(0, 9.0), at(0, 11.0)), item("b", at(0, 10.0), at(0, 12.0)), item("c", at(0, 14.0), at(0, 15.0))),
                at(0, 8.0),
            )
            val bars = week.days[0].bars
            assertEquals(listOf("a", "b", "c"), bars.map { it.item.id })
            assertEquals(listOf(0, 1, 0), bars.map { it.lane })
            assertEquals(listOf(2, 2, 1), bars.map { it.lanes })
        }

        @Test
        fun aFreedLaneIsTakenAgainInTheSameCluster() {
            // b overlaps a and c, which do not overlap each other: two lanes, c back in the first.
            val week = layout(
                listOf(item("a", at(0, 9.0), at(0, 10.0)), item("b", at(0, 9.5), at(0, 12.0)), item("c", at(0, 10.0), at(0, 11.0))),
                at(0, 8.0),
                minimumHeight = 0.0,
            )
            assertEquals(listOf(0, 1, 0), week.days[0].bars.map { it.lane })
            assertEquals(listOf(2, 2, 2), week.days[0].bars.map { it.lanes })
        }

        @Test
        fun pastTheLanesTheEventsAreCounted() {
            val week = layout((0 until 5).map { item("e$it", at(0, 9.0), at(0, 10.0)) }, at(0, 8.0), maxLanes = 3)
            assertEquals(3, week.days[0].bars.size)
            assertTrue(week.days[0].bars.all { it.lanes == 3 })
            assertEquals(2, week.days[0].hidden)
        }

        @Test
        fun anEventOverMidnightHasABarEachDay() {
            val week = layout(listOf(item("night", at(0, 22.0), at(1, 2.0))), at(0, 8.0))
            assertEquals(0 to 24, week.firstHour to week.lastHour)
            val first = week.days[0].bars[0]
            close(22.0 / 24, first.top)
            close(2.0 / 24, first.height)
            val second = week.days[1].bars[0]
            close(0.0, second.top)
            close(2.0 / 24, second.height)
            assertTrue(week.days[2].bars.isEmpty())
        }

        @Test
        fun anEventEndingAtMidnightEndsThatDay() {
            val week = layout(listOf(item("eve", at(0, 21.0), at(1, 0.0))), at(0, 8.0))
            assertEquals(24, week.lastHour)
            assertEquals(1, week.days[0].bars.size)
            assertTrue(week.days[1].bars.isEmpty())
        }

        @Test
        fun allDayEventsGoOverEachDayTheyCover() {
            val week = layout(listOf(item("trip", at(1, 0.0), at(3, 0.0), allDay = true)), at(0, 8.0))
            assertEquals(listOf(listOf(), listOf("trip"), listOf("trip"), listOf(), listOf(), listOf(), listOf()), week.days.map { d -> d.allDay.map { it.id } })
            assertTrue(week.days.all { it.bars.isEmpty() })
            assertEquals(8 to 20, week.firstHour to week.lastHour)
        }
    }

    companion object {
        val UTC: ZoneId = ZoneOffset.UTC

        /** Monday 11 January 2027, midnight UTC. */
        private val monday = ZonedDateTime.of(2027, 1, 11, 0, 0, 0, 0, UTC).toInstant().toEpochMilli()

        /** [day] days after Monday, at [hour] (fractions are minutes). */
        fun at(day: Int, hour: Double): Long = monday + day * 86_400_000L + (hour * 3_600_000).toLong()

        const val PERSONAL = "aa000001-0000-4000-8000-000000000001"
        const val WORK = "aa000002-0000-4000-8000-000000000002"
        const val HOME = "cc000001-0000-4000-8000-000000000001"
        const val OFFICE = "cc000002-0000-4000-8000-000000000002"
        const val FAMILY = "cc000003-0000-4000-8000-000000000003"
        const val COLLEAGUE = "cc000004-0000-4000-8000-000000000004"

        val calendars = listOf(
            WidgetCalendar(HOME, "Maison", "#2fd17c", PERSONAL, "Personnel"),
            WidgetCalendar(FAMILY, "Famille", "#7da9ff", PERSONAL, "Personnel"),
            WidgetCalendar(OFFICE, "Bureau", "#f2b033", WORK, "Travail"),
            WidgetCalendar(COLLEAGUE, "Sophie", "#ff9a80", shared = true, owner = "Sophie"),
        )

        fun event(id: String, title: String? = null, calendar: String?, from: Long, to: Long, allDay: Boolean = false) = WidgetEvent(
            id = id,
            title = title ?: id,
            start = from,
            end = to,
            allDay = allDay,
            color = calendars.firstOrNull { it.id == calendar }?.color,
            calendarId = calendar,
        )

        fun item(id: String, from: Long, to: Long, allDay: Boolean = false): AgendaItem =
            AgendaItem.merging(listOf(event(id, calendar = HOME, from = from, to = to, allDay = allDay)))[0]
    }
}
