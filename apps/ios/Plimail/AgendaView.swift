import PlimailKit
import PlimailWidgetData
import SwiftUI

/// the mobile mockup Agenda, drawn like Calendar on the iPhone: the month, "Aujourd'hui" and the calendars,
/// then the days on the hour grid (AgendaDayView, AgendaDayGrid), the months in one continuous scroll
/// (AgendaMonthScroll) or the years (AgendaYearView). A pinch moves between them, as on Calendar: closing the fingers
/// goes from the day to three days, the month and the year, opening them comes back, on the day or the month under
/// them. A tap on an event opens it; an invitation can be answered there.
struct AgendaView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    /// The first day of the grid, the first day of the list, the day the month view opens on.
    @State private var selected = Calendar.current.startOfDay(for: .now)
    /// The month at the top of the month view.
    @State private var visibleMonth = MonthLayout.start(of: .now)
    /// Bumped by "Aujourd'hui", for the views that scroll back to today.
    @State private var scrollRequest = 0
    @State private var calendars: [CalendarInfo] = []
    @State private var loaded = false
    @State private var failed = false
    @State private var syncing = false
    @State private var creating = false
    /// The time a tap on the grid chose for the new event.
    @State private var creatingAt: Date?
    @State private var detail: CalendarEvent?
    @State private var editing: CalendarEvent?
    @State private var managingCalendars = false
    /// The invitations without the shell around (the previews); in the app they are the shell's, shared with the tab.
    @State private var ownInvitations: [PendingInvitation] = []
    /// The list is scrolled to its top, where today is.
    @State private var listAtTop = true
    @State private var showingInbox = false
    /// A reminder falls in the next 24 hours: "À traiter" has something to show even with no invitation.
    @State private var hasReminders = false
    @Environment(\.timeFormat) private var timeFormat
    @AppStorage("agendaMode") private var mode = AgendaMode.day
    /// The year view, one pinch out of the month view; `mode` stays `.month` under it.
    @State private var showsYear = false
    @State private var visibleYear = Calendar.current.component(.year, from: .now)
    /// The grid view the list button and a pinch on the list go back to.
    @AppStorage("agendaModeBeforeList") private var modeBeforeList = AgendaMode.day
    /// How far the list reaches, in days from today: it grows as the end of the list comes on screen.
    @State private var listSpan = AgendaListSpan.initial
    /// The month view's scroll, which the loading waits for.
    @State private var scroll = AgendaScrollGate()
    /// The way and the centre of the last zoom: the view leaving shrinks or grows from there, the new one the reverse.
    @State private var zoomingOut = true
    @State private var zoomAnchor = UnitPoint.center
    /// A step between two views is under way: a second one waits for it.
    @State private var stepping = false
    /// Two fingers are on the content, or have just lifted: its taps are off and their actions ignored, so the fingers
    /// of a pinch that lift on a day, a month or an empty hour do not open it or start an event there.
    @State private var pinching = false
    @State private var pinchEnd: Task<Void, Never>?
    @State private var feedback = AgendaPinchFeedback()
    @State private var targets = AgendaZoomTargets()
    @Environment(ShellChrome.self) private var chrome: ShellChrome?
    @Environment(ShellPage.self) private var page: ShellPage?
    @Environment(\.shellTabActive) private var tabActive
    @Environment(\.scenePhase) private var scenePhase

    /// The days the events are loaded for: around the grid's days, around the month on screen, or a month from the
    /// chosen day for the list.
    private var range: (start: Date, end: Date) {
        switch mode {
        case .day, .threeDays:
            return AgendaRange.days(around: selected)
        case .month:
            return AgendaRange.months(around: visibleMonth)
        case .list:
            let today = Calendar.current.startOfDay(for: .now)
            return (today, Calendar.current.date(byAdding: .day, value: listSpan, to: today) ?? today)
        }
    }

    /// The events of every month read so far.
    private var feed: AgendaFeed { store.agenda }

    /// What the reading ahead goes around: the day, the month or the year on screen.
    private var focus: Date {
        if showsYear {
            let middle = DateComponents(year: visibleYear, month: 7, day: 1)
            return Calendar.current.date(from: middle) ?? visibleMonth
        }
        switch mode {
        case .day, .threeDays: return selected
        case .month: return visibleMonth
        case .list: return Calendar.current.startOfDay(for: .now)
        }
    }

    /// The events by day; none before the calendars are known, which give them their colours.
    private var days: AgendaDayIndex { loaded ? feed.days : AgendaDayIndex([]) }

    /// The events the hour grids may slide in, and not years of them: they look through all they are given.
    private var nearby: [CalendarEvent] {
        let near = AgendaRange.days(around: selected)
        return days.events(from: near.start, to: near.end)
    }

    private var canCreate: Bool { !calendars.allSatisfy(\.readOnly) }

    var body: some View {
        screenWithSheets
            .task(id: LoadKey(start: range.start, end: range.end)) { await load(afterScroll: true) }
            .onChange(of: visibleYear) { if showsYear { readAhead() } }
            .onChange(of: scenePhase) { if scenePhase != .active { store.keepAgendaNow() } }
            .modifier(AgendaReturn(active: tabActive && scenePhase == .active && !store.isOffline, revision: store.agendaRevision) { changed in
                await load(remindersChanged: changed, afterScroll: !changed)
            })
    }

    /// Apart from `body`: a longer chain of modifiers is too much for the compiler to type-check in reasonable time.
    private var screenWithSheets: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
                // A view zooming in or out grows past the content for a moment: under the header, not over it.
                .background(Color.canvas)
                .zIndex(1)
            content
        }
        .onChange(of: mode) { page?.scrolledDown = false }
        .onChange(of: showsYear) { page?.scrolledDown = false }
        .background(Color.canvas.ignoresSafeArea())
        .overlay { if !loaded { ProgressView().tint(Color.ink2) } }
        .overlay(alignment: .top) {
            if loaded, failed, !isKept, mode != .list {
                Text("Impossible de charger l'agenda.")
                    .plimailFont(13, weight: .medium)
                    .foregroundStyle(Color.ink)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(Color.surfaceRaised, in: Capsule())
                    .overlay(Capsule().stroke(Color.line, lineWidth: 1))
                    .padding(.top, 150)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            FloatingButton(label: String(localized: "Nouvel événement")) {
                // A finger of a pinch that came down on the button is not a tap on it.
                guard !pinching else { return }
                creatingAt = nil
                creating = true
            }
            .disabled(!canCreate)
            .accessibilityIdentifier("newEventButton")
        }
        .sheet(item: $detail) { event in
            EventDetailSheet(
                event: event, color: color(of: event), canEdit: !event.readOnly,
                edit: {
                    detail = nil
                    editing = event
                },
                delete: {
                    detail = nil
                    remove(event)
                },
                answer: { answer in
                    detail = nil
                    Task { await reply(event, answer) }
                })
        }
        .sheet(item: $editing) { event in
            NewEventSheet(calendars: calendars.filter { !$0.readOnly }, day: event.start, editing: event) { saved in
                Task { await take(saved) }
            }
        }
        .sheet(isPresented: $showingInbox) {
            AgendaInboxSheet(invitations: invitationsBinding, calendars: calendars) {
                Task { await load(remindersChanged: true) }
            }
        }
        // A tapped reminder (a notification, or a row of "À traiter"): its day, and the event over it.
        .onChange(of: ReminderCenter.shared.opening, initial: true) { _, link in
            guard let link else { return }
            ReminderCenter.shared.opening = nil
            Task { await openReminder(link) }
        }
        .sheet(isPresented: $managingCalendars, onDismiss: { Task { await load() } }) {
            AgendaCalendarsSheet()
        }
        .sheet(isPresented: $creating) {
            NewEventSheet(calendars: calendars.filter { !$0.readOnly }, day: creatingAt ?? selected, start: creatingAt) { saved in
                Task { await take(saved) }
            }
        }
    }

    /// The invitations waiting for an answer: the bell's badge, the tab's, and the first part of "À traiter".
    private var invitations: [PendingInvitation] { chrome?.invitations ?? ownInvitations }

    private var invitationsBinding: Binding<[PendingInvitation]> {
        Binding(
            get: { invitations },
            set: { list in
                if let chrome { chrome.invitations = list } else { ownInvitations = list }
            })
    }

    /// Whether today is on screen: the day or one of the three days shown, the month or the year at the top, the list
    /// at its top. "Aujourd'hui" shows only when it is not.
    private var todayInView: Bool {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: .now)
        if showsYear { return visibleYear == calendar.component(.year, from: today) }
        switch mode {
        case .day: return calendar.isDate(selected, inSameDayAs: today)
        case .threeDays:
            let first = calendar.startOfDay(for: selected)
            let days = calendar.dateComponents([.day], from: first, to: today).day ?? -1
            return (0..<3).contains(days)
        case .month: return calendar.isDate(visibleMonth, equalTo: today, toGranularity: .month)
        case .list: return listAtTop
        }
    }

    /// "Décembre", with the year when it is not this one: the chosen day's month, or the one on screen in the month view.
    private var title: String {
        if showsYear { return String(visibleYear) }
        if mode == .list { return String(localized: "Planning") }
        let month = mode == .month ? visibleMonth : selected
        let thisYear = Calendar.current.isDate(month, equalTo: .now, toGranularity: .year)
        return (thisYear
            ? month.formatted(.dateTime.month(.wide))
            : month.formatted(.dateTime.month(.wide).year())).capitalizedFirst
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            titleRow
            staleLine
            if !showsYear {
                Group {
                    switch mode {
                    case .month: weekdayLetters
                    case .threeDays: threeDayHeads
                    case .day: AgendaWeekStrip(day: $selected)
                    case .list: EmptyView()
                    }
                }
                // Seven discs on a line: at the accessibility sizes they took nearly twice the width of the screen.
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, mode == .month && !showsYear ? 4 : 8)
    }

    /// The days on screen are known, from this launch or an earlier one.
    private var isKept: Bool { loaded && feed.covers(range.start, range.end) }

    /// As over the mail list: what is on screen may be old.
    @ViewBuilder private var staleLine: some View {
        if isKept, store.sample == nil {
            if store.isOffline {
                OfflineBanner(text: "Hors ligne : l'agenda peut dater.", identifier: "agendaOffline")
            } else if failed {
                OfflineBanner(
                    text: "Agenda non mis à jour : le serveur n'a pas pu le donner.", symbol: "exclamationmark.triangle",
                    identifier: "agendaStale")
            }
        }
    }

    private var titleRow: some View {
        HStack(spacing: 4) {
            ProfileAvatarButton().padding(.leading, -6)
            TabHeaderTitle(text: title, identifier: "agendaTitle").padding(.leading, 2)
            Spacer(minLength: 8)
            if !todayInView {
                todayButton.transition(.scale(scale: 0.5).combined(with: .opacity))
            }
            listButton
            // With no invitation and no reminder in the next 24 hours, "À traiter" has nothing to show.
            if !invitations.isEmpty || hasReminders { bellButton }
            IconButton(symbol: "calendar", label: String(localized: "Agendas"), size: 20) {
                managingCalendars = true
            }
            // The glyph sits 14 pt from the edge, as on the mail screens.
            .padding(.trailing, -12)
            .accessibilityIdentifier("agendaCalendarsButton")
        }
        .frame(height: 44)
        .animation(.snappy(duration: 0.25), value: todayInView)
    }

    /// Back to today: its date in a ring, as small as the header's other round buttons.
    private var todayButton: some View {
        Button {
            selected = Calendar.current.startOfDay(for: .now)
            visibleMonth = MonthLayout.start(of: .now)
            visibleYear = Calendar.current.component(.year, from: .now)
            scrollRequest += 1
        } label: {
            Text(Date.now.formatted(.dateTime.day()))
                .font(.system(size: 13, weight: .semibold).monospacedDigit())
                .foregroundStyle(Color.ink)
                .frame(width: 30, height: 30)
                .overlay(Circle().stroke(Color.ink, lineWidth: 1.5))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.trailing, -6)
        .accessibilityLabel("Aujourd'hui")
        .accessibilityIdentifier("todayButton")
    }

    /// Switches between the list and the grid view it was opened from: filled while the list is on screen.
    private var listButton: some View {
        let on = mode == .list
        return Button(action: toggleList) {
            Image(systemName: "list.bullet")
                .plimailFont(17, weight: .semibold)
                .foregroundStyle(on ? Color.onPrimary : Color.ink)
                .frame(width: 34, height: 34)
                .background(on ? Color.primaryFill : Color.clear, in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.leading, 4)
        .padding(.trailing, -6)
        .accessibilityLabel("Planning")
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("agendaListButton")
    }

    /// "À traiter": the invitations waiting for an answer, counted on its badge, and the reminders of the next 24 hours.
    private var bellButton: some View {
        Button { showingInbox = true } label: {
            Image(systemName: "bell")
                .plimailFont(17, weight: .semibold)
                .foregroundStyle(Color.ink)
                .frame(width: 34, height: 34)
                .overlay(alignment: .topTrailing) {
                    if !invitations.isEmpty {
                        Text(invitations.count > 99 ? "99+" : "\(invitations.count)")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(Color.onAccent)
                            .padding(.horizontal, 5)
                            .frame(minWidth: 18, minHeight: 18)
                            .background(Color.info, in: Capsule())
                            .overlay(Capsule().stroke(Color.canvas, lineWidth: 2))
                            .fixedSize()
                            .offset(x: 6, y: -4)
                    }
                }
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.trailing, -6)
        .accessibilityLabel("À traiter")
        .accessibilityValue(
            invitations.isEmpty
                ? "" : invitations.count == 1
                    ? String(localized: "1 invitation en attente")
                    : String(localized: "\(invitations.count) invitations en attente"))
        .accessibilityIdentifier("agendaInboxButton")
    }

    private func toggleList() {
        guard !stepping else { return }
        if mode == .list {
            step(out: false, anchor: .top) { mode = modeBeforeList == .list ? .day : modeBeforeList }
        } else {
            modeBeforeList = mode
            listSpan = AgendaListSpan.initial
            step(out: true, anchor: .top) {
                showsYear = false
                mode = .list
            }
        }
    }

    /// "mar. 15" over each of the three columns of the grid, today on a disc.
    private var threeDayHeads: some View {
        let calendar = Calendar.current
        let first = calendar.startOfDay(for: selected)
        return HStack(spacing: 0) {
            Color.clear.frame(width: 52)
            ForEach(0..<3, id: \.self) { offset in
                let day = calendar.date(byAdding: .day, value: offset, to: first) ?? first
                let today = calendar.isDateInToday(day)
                HStack(spacing: 6) {
                    Text(day.formatted(.dateTime.weekday(.abbreviated)))
                        .plimailFont(13)
                        .foregroundStyle(Color.ink2)
                    AgendaDayNumber(date: day, filled: today, size: 17, diameter: 34, weight: .semibold)
                }
                .frame(maxWidth: .infinity)
            }
        }
        .frame(height: 36)
        .padding(.horizontal, -16)
        .accessibilityHidden(true)
    }

    /// L M M J V S D over the columns of the month view.
    private var weekdayLetters: some View {
        HStack(spacing: 0) {
            ForEach(Array(Week.days(around: .now).enumerated()), id: \.offset) { _, day in
                Text(day.formatted(.dateTime.weekday(.narrow)))
                    .plimailFont(12, weight: .medium)
                    .foregroundStyle(Color.ink2)
                    .frame(maxWidth: .infinity)
            }
        }
        .frame(height: 20)
        // The month view runs edge to edge: the letters sit over its columns.
        .padding(.horizontal, -16)
        .accessibilityHidden(true)
    }

    // MARK: Zooming

    /// What the content area shows: the year view sits over the month (`mode` stays `.month` under it).
    private enum Screen: Hashable {
        case year, month, threeDays, day, list
    }

    private var screen: Screen {
        if showsYear { return .year }
        switch mode {
        case .month: return .month
        case .threeDays: return .threeDays
        case .day: return .day
        case .list: return .list
        }
    }

    /// The view on screen, under the pinch: Jour, 3 jours, Mois and Année are one chain, a pinch moves one step
    /// along it, closing the fingers towards the year, opening them towards the day.
    private var content: some View {
        ZStack {
            screenView
                .id(screen)
                .transition(zoomTransition)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .coordinateSpace(.named(AgendaZoomTargets.space))
        .modifier(AgendaPinchFeedbackEffect(feedback: feedback))
        .allowsHitTesting(!pinching)
        .background {
            AgendaPinchCatcher(
                enabled: tabActive,
                began: {
                    pinchEnd?.cancel()
                    if !pinching { pinching = true }
                },
                changed: { scale, unit in
                    guard !stepping else { return }
                    feedback.anchor = unit
                    // The content follows the fingers a little, so the pinch is felt before the step.
                    feedback.scale = min(max(1 + (scale - 1) * 0.25, 0.95), 1.05)
                },
                stepped: { out, point, unit in zoom(out: out, at: point, unit: unit) },
                ended: { stepped in
                    if !stepped { withAnimation(.snappy(duration: 0.25)) { feedback.scale = 1 } }
                    pinchEnd?.cancel()
                    pinchEnd = Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(300))
                        guard !Task.isCancelled else { return }
                        pinching = false
                    }
                })
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { targets.size = $0 }
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: Text("Dézoomer")) { zoom(out: true, at: nil, unit: .center) }
        .accessibilityAction(named: Text("Zoomer")) { zoom(out: false, at: nil, unit: .center) }
    }

    @ViewBuilder private var screenView: some View {
        switch screen {
        case .year:
            AgendaYearView(year: $visibleYear, scrollRequest: scrollRequest, targets: targets) { month in
                guard !pinching else { return }
                let anchor = targets.months[month].map { targets.unit(CGPoint(x: $0.midX, y: $0.midY)) } ?? .center
                step(out: false, anchor: anchor) { openMonth(month) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("agendaYear")
        case .month:
            AgendaMonthScroll(
                days: days, anchor: selected, scrollRequest: scrollRequest, visibleMonth: $visibleMonth,
                targets: targets, gate: scroll, color: eventColor(of:),
                open: { day in
                    guard !pinching else { return }
                    step(out: false, anchor: anchor(of: day)) {
                        selected = Calendar.current.startOfDay(for: day)
                        mode = .day
                    }
                })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("agendaMonth")
        case .threeDays:
            AgendaDayGrid(
                events: nearby, firstDay: $selected, scrollRequest: scrollRequest, canCreate: canCreate,
                workingHours: store.preferences.workingHours, tint: tint(of:), open: { if !pinching { detail = $0 } },
                create: { start in
                    guard !pinching else { return }
                    creatingAt = start
                    creating = true
                })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("agendaThreeDays")
        case .day:
            AgendaDayView(
                events: nearby, day: $selected, scrollRequest: scrollRequest, canCreate: canCreate,
                workingHours: store.preferences.workingHours, tint: tint(of:), open: { if !pinching { detail = $0 } },
                create: { start in
                    guard !pinching else { return }
                    creatingAt = start
                    creating = true
                },
                refresh: { await sync() })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("agendaDay")
        case .list:
            let ready = loaded && feed.covers(range.start, range.end)
            AgendaListView(
                days: days, horizon: range.end, ready: ready, failed: failed,
                atEnd: listSpan >= AgendaListSpan.most, scrollRequest: scrollRequest, atTop: $listAtTop, color: color(of:),
                calendarName: { event in calendars.first { $0.id == event.calendarId }?.name },
                open: { if !pinching { detail = $0 } },
                loadMore: {
                    guard ready, listSpan < AgendaListSpan.most else { return }
                    listSpan = min(listSpan + AgendaListSpan.step, AgendaListSpan.most)
                },
                refresh: { await sync() })
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("agendaList")
        }
    }

    /// Zooming out, the view on screen shrinks into its place in the wider one, which settles from a little closer;
    /// zooming in, the reverse. Both around the fingers, or the day or the month that was tapped.
    private var zoomTransition: AnyTransition {
        let shrink = AnyTransition.scale(scale: 0.5, anchor: zoomAnchor).combined(with: .opacity)
        let grow = AnyTransition.scale(scale: 1.6, anchor: zoomAnchor).combined(with: .opacity)
        return zoomingOut
            ? .asymmetric(insertion: grow, removal: shrink)
            : .asymmetric(insertion: shrink, removal: grow)
    }

    /// One step along Année, Mois, 3 jours, Jour, on the day or the month under `point` when there is one.
    private func zoom(out: Bool, at point: CGPoint?, unit: UnitPoint) {
        guard !stepping else { return }
        let calendar = Calendar.current
        let change: (() -> Void)?
        if screen == .list {
            // A pinch either way leaves the list for the grid view it was opened from.
            change = { mode = modeBeforeList == .list ? .day : modeBeforeList }
        } else if out {
            switch screen {
            case .day: change = { mode = .threeDays }
            case .threeDays:
                change = {
                    // The month the grid is on.
                    visibleMonth = MonthLayout.start(of: selected)
                    mode = .month
                }
            case .month:
                change = {
                    visibleYear = calendar.component(.year, from: visibleMonth)
                    showsYear = true
                }
            case .year, .list: change = nil
            }
        } else {
            switch screen {
            case .year:
                let month = point.flatMap(targets.month(at:)) ?? defaultMonth(of: visibleYear)
                change = { openMonth(month) }
            case .month:
                let day = point.flatMap(monthDay(at:)) ?? defaultDay(in: visibleMonth)
                change = {
                    selected = day
                    mode = .threeDays
                }
            case .threeDays:
                let day = point.flatMap(gridDay(at:)) ?? selected
                change = {
                    selected = day
                    mode = .day
                }
            case .day, .list: change = nil
            }
        }
        guard let change else {
            // The end of the chain: the content gives a little and comes back.
            withAnimation(.snappy(duration: 0.25)) { feedback.scale = 1 }
            return
        }
        step(out: out, anchor: unit, change)
    }

    /// Changes the view with the zoom transition: the way and the anchor are set first, so the view that leaves is
    /// drawn with them before it goes, then the change runs in the next frame, animated.
    private func step(out: Bool, anchor: UnitPoint, _ change: @escaping () -> Void) {
        guard !stepping else { return }
        stepping = true
        zoomingOut = out
        zoomAnchor = anchor
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(20))
            withAnimation(.snappy(duration: 0.38)) {
                change()
                feedback.scale = 1
            }
            try? await Task.sleep(for: .milliseconds(380))
            stepping = false
        }
    }

    /// The month view on `month`: today when it is this month, its first day otherwise.
    private func openMonth(_ month: Date) {
        let calendar = Calendar.current
        let start = MonthLayout.start(of: month)
        selected = calendar.isDate(.now, equalTo: start, toGranularity: .month) ? calendar.startOfDay(for: .now) : start
        visibleMonth = start
        mode = .month
        showsYear = false
    }

    /// The month a pinch on the year's title or between the months opens: this one in this year, January otherwise.
    private func defaultMonth(of year: Int) -> Date {
        let calendar = Calendar.current
        let thisYear = calendar.component(.year, from: .now) == year
        let month = thisYear ? calendar.component(.month, from: .now) : 1
        return calendar.date(from: DateComponents(year: year, month: month, day: 1)) ?? visibleMonth
    }

    /// The chosen day when it is in the month on screen, else today when it is, else the month's first day.
    private func defaultDay(in month: Date) -> Date {
        let calendar = Calendar.current
        if calendar.isDate(selected, equalTo: month, toGranularity: .month) { return selected }
        return calendar.isDate(.now, equalTo: month, toGranularity: .month) ? calendar.startOfDay(for: .now) : month
    }

    /// The day of the month view under `point`.
    private func monthDay(at point: CGPoint) -> Date? {
        guard let (monday, frame) = targets.week(at: point), frame.width > 0 else { return nil }
        let column = min(max(Int((point.x - frame.minX) / (frame.width / 7)), 0), 6)
        return Calendar.current.date(byAdding: .day, value: column, to: monday)
    }

    /// The day of the 3-day grid's column under `point`; the hours on the left count as the first column.
    private func gridDay(at point: CGPoint) -> Date? {
        let width = (targets.size.width - AgendaDayGrid.timeWidth) / CGFloat(AgendaDayGrid.visibleDays)
        guard width > 0 else { return nil }
        let index = min(max(Int((point.x - AgendaDayGrid.timeWidth) / width), 0), AgendaDayGrid.visibleDays - 1)
        return Calendar.current.date(byAdding: .day, value: index, to: Calendar.current.startOfDay(for: selected))
    }

    /// The centre of `day`'s cell in the month view, in the content's unit square.
    private func anchor(of day: Date) -> UnitPoint {
        let calendar = Calendar.current
        guard let monday = Week.days(around: day, calendar: calendar).first,
            let frame = targets.weeks[calendar.startOfDay(for: monday)]
        else { return .center }
        let column = calendar.dateComponents([.day], from: calendar.startOfDay(for: monday), to: calendar.startOfDay(for: day)).day ?? 0
        let x = frame.minX + (CGFloat(column) + 0.5) * frame.width / 7
        return targets.unit(CGPoint(x: x, y: frame.midY))
    }

    /// The event's own colour, else its calendar's: every view draws it with this one.
    private func eventColor(of event: CalendarEvent) -> String? {
        event.displayColor(in: calendars)
    }

    private func color(of event: CalendarEvent) -> Color {
        eventColor(of: event).flatMap { Color(accountHex: $0) } ?? Color.info
    }

    private func tint(of event: CalendarEvent) -> EventTint {
        EventTint(hex: eventColor(of: event))
    }

    // MARK: Actions

    /// `remindersChanged`: an event or an answer just changed, the phone schedules its reminders again at once.
    /// `afterScroll`: the view moved, or came back on screen: what it shows is asked for only when it is not known, or was
    /// read a while ago. Otherwise something changed: every month is read again, behind the ones on screen.
    private func load(remindersChanged: Bool = false, afterScroll: Bool = false) async {
        let store = self.store
        let model = self.model
        let feed = self.feed
        if let sample = store.sample {
            guard !loaded else { return }
            calendars = sample.calendars
            await feed.show(sample: sample.events)
            loaded = true
            return
        }
        let scroll = self.scroll
        feed.isMoving = { scroll.scrolling }
        feed.follow(.current)
        if !afterScroll { await feed.expire() }
        let (start, end) = range
        // The phone's copy first: the server's answers replace it.
        if !loaded, let kept = await store.restoreAgenda(), !loaded {
            calendars = kept
            loaded = true
        }
        if feed.isFresh(start, end), loaded {
            failed = false
            readAhead()
            return
        }
        // A month that changes again within this wait cancels the task before it asks for anything.
        if afterScroll, feed.covers(start, end) { await scroll.idle(atMost: .milliseconds(200)) }
        guard !Task.isCancelled else { return }
        let fetch = self.fetch
        let place = focus
        do {
            async let list = store.client.calendars()
            async let read: Void = feed.load(from: start, to: end, focus: place, force: !afterScroll, fetch: fetch)
            try await read
            let loadedCalendars = try await list
            if loadedCalendars != calendars { calendars = loadedCalendars }
            await feed.setCalendars(Set(loadedCalendars.map(\.id)))
            store.agendaCalendars = loadedCalendars
            failed = false
            loaded = true
            readAhead()
            ReminderCenter.shared.refresh(
                client: store.client, format: timeFormat, force: remindersChanged, mayAsk: tabActive)
            if let pending = try? await store.client.pendingInvitations() {
                if pending != invitations { invitationsBinding.wrappedValue = pending }
            }
            let now = Date.now
            if let due = try? await store.client.dueReminders(from: now, to: now.addingTimeInterval(24 * 3600)) {
                hasReminders = !due.isEmpty
            }
        } catch {
            guard model.failure(error) != nil else { return }
            failed = true
        }
        loaded = true
    }

    private var fetch: AgendaFeed.Fetch {
        let client = store.client
        return { span in try await client.agenda(from: span.start, to: span.end) }
    }

    private func readAhead() {
        guard store.sample == nil else { return }
        feed.fill(from: range.start, to: range.end, focus: focus, fetch: fetch)
    }

    /// What the form saved, on screen at once; nil when only the server knows what became of it.
    private func take(_ saved: SavedEvent?) async {
        if let saved { await feed.take(saved) }
        await load(remindersChanged: true)
    }

    private func sync() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else { return }
        syncing = true
        defer { syncing = false }
        do {
            try await store.client.syncCalendars()
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
        await load(remindersChanged: true)
    }

    /// The day of a tapped reminder, and its event over it once found among that day's.
    private func openReminder(_ link: ReminderCenter.ReminderLink) async {
        let calendar = Calendar.current
        let day = calendar.startOfDay(for: link.start)
        detail = nil
        selected = day
        visibleMonth = MonthLayout.start(of: day)
        if showsYear { showsYear = false }
        if let sample = store.sample {
            detail = sample.events.first { $0.eventId == link.eventId }
            return
        }
        guard let end = calendar.date(byAdding: .day, value: 1, to: day),
            let found = try? await store.client.events(from: day, to: end)
        else { return }
        // The occurrence that starts then; any of the event's on that day otherwise.
        let matches = found.filter { $0.eventId == link.eventId }
        detail = matches.min { abs($0.start.timeIntervalSince(link.start)) < abs($1.start.timeIntervalSince(link.start)) }
    }

    /// Takes the event off the screen and deletes it on the server once the "Annuler" toast has gone.
    private func remove(_ event: CalendarEvent) {
        let store = self.store
        let model = self.model
        let id = event.eventId
        let title: String = event.summary.isEmpty ? String(localized: "(sans titre)") : event.summary
        let feed = self.feed
        Task { await feed.hide(eventId: id) }
        store.show(
            String(localized: "Événement supprimé"),
            undo: { Task { await feed.restore(eventId: id) } },
            commit: {
                guard store.sample == nil else { return }
                do {
                    let mail: EventMail = try await store.client.deleteEvent(eventId: id)
                    if let untold = mail.text(event: title) { store.show(untold, isError: true, stays: true) }
                } catch {
                    await feed.restore(eventId: id)
                    // It also ends a session the server no longer knows.
                    _ = model.failure(error)
                    let late = LateFailure(error)
                    store.show(late.deleteText(title, in: .agenda), isError: true, stays: true)
                    if late == .unsure { await load(remindersChanged: true) }
                }
            })
    }

    private func reply(_ event: CalendarEvent, _ answer: CalendarEvent.Answer) async {
        let store = self.store
        let model = self.model
        do {
            var mail = EventMail.fine
            if store.sample == nil { mail = try await store.client.answer(eventId: event.eventId, answer) }
            // Every occurrence of the event has the same answer.
            await feed.change(eventId: event.eventId) { $0.awaitsAnswer = false }
            if let untold = mail.answerText {
                store.show(untold, isError: true, stays: true)
                return
            }
            let text: String =
                switch answer {
                case .accepted: String(localized: "Invitation acceptée")
                case .tentative: String(localized: "Réponse envoyée : peut-être")
                case .declined: String(localized: "Invitation refusée")
                }
            store.show(text)
        } catch let error as PlimailError where error.isAnswerBusy {
            // An earlier answer may be written already: the event is read again.
            store.show(PlimailError.answerBusyText)
            await load(remindersChanged: true)
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }
}

/// The views of the agenda: `day` is one day over the whole width, `threeDays` the hour grid over three days, both
/// reached by pinching with `month`; `list` is the "Planning", reached by its button in the header.
enum AgendaMode: String {
    case month, threeDays, day, list
}

/// How far the list reaches, in days from today.
private enum AgendaListSpan {
    static let initial = 60
    static let step = 60
    static let most = 366
}

/// What the events on screen are loaded for: reloading when the range changes, not when the day does within it.
private struct LoadKey: Hashable {
    let start: Date
    let end: Date
}

/// Tells the agenda that it is on screen again (false), or that a calendar account changed (true).
private struct AgendaReturn: ViewModifier {
    let active: Bool
    let revision: Int
    let load: (Bool) async -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: active) { if active { Task { await load(false) } } }
            .onChange(of: revision) { Task { await load(true) } }
    }
}

private struct AnswerButton: View {
    let title: String
    let filled: Bool
    let tint: Color
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .plimailFont(13, weight: .medium)
                .foregroundStyle(tint)
                .padding(.horizontal, 12)
                .frame(minHeight: 32)
                .background(filled ? Color.primaryFill : Color.clear, in: RoundedRectangle(cornerRadius: 8))
                .overlay {
                    if !filled { RoundedRectangle(cornerRadius: 8).stroke(Color.lineStrong, lineWidth: 1) }
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// "Nouvel événement": a title, a calendar, its colour, all day or the times, a place.
struct NewEventSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// Read again when the server refuses a colour another calendar took meanwhile.
    @State private var calendars: [CalendarInfo]
    let editing: CalendarEvent?
    let created: (SavedEvent?) -> Void
    @State private var summary: String
    @State private var calendarId: String
    @State private var allDay: Bool
    @State private var start: Date
    @State private var end: Date
    @State private var location: String
    /// The event's own colour, one of the calendar's `eventColors`; nil: the calendar's.
    @State private var color: String?
    @State private var saving = false
    @State private var failure: String?
    @State private var picking: Picking?
    @State private var reminders: [EventReminder] = []
    /// What the server holds for the event being edited; nil until read. A read that failed leaves it nil, and the
    /// form then does not write the reminders, so it never wipes ones it could not show.
    @State private var savedReminders: [EventReminder]?
    @State private var remindersFailed = false
    /// The user changed the list: a calendar's defaults no longer replace it.
    @State private var remindersTouched = false
    @State private var defaults: [String: [EventReminder]] = [:]
    private let kept: KeptMove?
    @State private var opening = OpenForm<NewEvent, MadeEvent>()
    @Environment(\.timeFormat) private var timeFormat

    /// `start`: the time a tap on the grid chose; else the next full hour of `day`. `kept`: an event whose move did not end, as it
    /// was typed.
    init(
        calendars: [CalendarInfo], day: Date, start: Date? = nil, editing: CalendarEvent? = nil, kept: KeptMove? = nil,
        created: @escaping (SavedEvent?) -> Void
    ) {
        _calendars = State(initialValue: calendars)
        self.editing = editing
        self.kept = kept
        self.created = created
        if let event = kept?.content.shown() {
            let isOffered: Bool = calendars.contains { $0.id == event.calendarId }
            if case .color(let hex) = event.colorChange { _color = State(initialValue: hex) }
            _summary = State(initialValue: event.summary)
            _location = State(initialValue: event.location)
            _allDay = State(initialValue: event.allDay)
            _calendarId = State(initialValue: isOffered ? event.calendarId : calendars.first?.id ?? "")
            _reminders = State(initialValue: event.reminders)
            _remindersTouched = State(initialValue: true)
            _start = State(initialValue: event.start)
            _end = State(initialValue: event.end)
            return
        }
        _color = State(initialValue: editing?.color)
        _summary = State(initialValue: editing?.summary ?? "")
        _location = State(initialValue: editing?.location ?? "")
        _allDay = State(initialValue: editing?.allDay ?? false)
        _calendarId = State(initialValue: editing?.calendarId ?? calendars.first?.id ?? "")
        if let editing {
            // An all-day event ends at the next midnight: the form shows its last day.
            let last = editing.allDay
                ? (Calendar.current.date(byAdding: .day, value: -1, to: editing.end) ?? editing.end) : editing.end
            _start = State(initialValue: editing.start)
            _end = State(initialValue: max(last, editing.start))
            return
        }
        if let start {
            _start = State(initialValue: start)
            _end = State(initialValue: start.addingTimeInterval(3600))
            return
        }
        // The next full hour of the chosen day.
        let calendar = Calendar.current
        let hour = calendar.isDateInToday(day) ? calendar.component(.hour, from: .now) + 1 : 9
        let begin = calendar.date(bySettingHour: min(hour, 23), minute: 0, second: 0, of: day) ?? day
        _start = State(initialValue: begin)
        _end = State(initialValue: begin.addingTimeInterval(3600))
    }

    var body: some View {
        VStack(spacing: 0) {
            EditorHeader(
                title: editing == nil ? String(localized: "Nouvel événement") : String(localized: "Modifier l'événement"),
                close: close, closeIdentifier: "cancelEventButton",
                confirmLabel: editing == nil ? String(localized: "Ajouter") : String(localized: "Enregistrer"),
                confirmIdentifier: "saveEventButton", canConfirm: canSave, busy: saving,
                confirm: { Task { await save() } })
            ScrollView { form }
                .scrollDismissesKeyboard(.interactively)
        }
        .background(Color.canvas.ignoresSafeArea())
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
        .onChange(of: start) { previous, next in
            // Moving the start keeps the length, and a reminder at an instant its distance to the start.
            end = end.addingTimeInterval(next.timeIntervalSince(previous))
            reminders = reminders.map { $0.moved(by: next.timeIntervalSince(previous)) }
        }
        .onChange(of: allDay) { picking = nil }
        .onChange(of: calendarId) {
            if editing == nil, !remindersTouched { reminders = defaults[calendarId] ?? [] }
            keepOfferedColor()
        }
        .task { await loadReminders() }
        .onAppear {
            opening.isOpen = true
            // From its opening on, the form has the move in hand.
            if let kept, let moves = store.moves { _ = opening.creation { moves.creation(of: kept) } }
        }
        .onDisappear { opening.isOpen = false }
    }

    private var canSave: Bool {
        !summary.trimmingCharacters(in: .whitespaces).isEmpty && !calendarId.isEmpty
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 0) {
            EditorRow {
                EditorTextField(prompt: String(localized: "Titre"), text: $summary, size: 17, weight: .semibold)
                    .submitLabel(.next)
                    .accessibilityIdentifier("eventTitleField")
            }
            EditorRow(label: String(localized: "Lieu"), labelWidth: 84) {
                EditorTextField(prompt: String(localized: "Ajouter un lieu"), text: $location)
                    .accessibilityIdentifier("eventLocationField")
            }
            EditorRow(label: String(localized: "Agenda"), labelWidth: 84) { calendarMenu }
            if let offered = chosenCalendar?.eventColors {
                EditorRow(label: String(localized: "Couleur"), labelWidth: 84) { colorSwatches(offered) }
            }
            EditorRow(label: String(localized: "Toute la journée")) {
                Spacer(minLength: 0)
                Toggle("Toute la journée", isOn: $allDay)
                    .labelsHidden()
                    .tint(Color(uiColor: UIColor.token(.signal)))
                    .accessibilityIdentifier("eventAllDayToggle")
            }
            whenRow(String(localized: "Début"), date: $start, field: .start)
            whenRow(String(localized: "Fin"), date: $end, field: .end)
            remindersRows
            if let failure {
                ErrorText(message: failure).padding(.vertical, 12)
            }
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 24)
    }

    // MARK: Reminders

    /// When the reminders count from: the start, or the local midnight of an all-day event's first day.
    private var reminderAnchor: Date { allDay ? Calendar.current.startOfDay(for: start) : start }

    private var shownReminders: [EventReminder] { EventReminder.normalized(reminders, start: reminderAnchor) }

    /// "Rappels": one row per reminder with its cross, then "Ajouter un rappel" while there are fewer than five.
    @ViewBuilder private var remindersRows: some View {
        let list = shownReminders
        let loading = editing != nil && savedReminders == nil && !remindersFailed && store.sample == nil
        ForEach(Array(list.enumerated()), id: \.element) { index, reminder in
            EditorRow(label: index == 0 ? String(localized: "Rappels") : " ", labelWidth: 84) {
                Text(reminder.label(allDay: allDay, start: reminderAnchor, format: timeFormat))
                    .plimailFont(15, digits: true)
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                Spacer(minLength: 0)
                Button {
                    remindersTouched = true
                    reminders.removeAll { $0 == reminder }
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .plimailFont(18)
                        .foregroundStyle(Color.ink3)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, -10)
                .accessibilityLabel(String(localized: "Supprimer le rappel « \(reminder.label(allDay: allDay, start: reminderAnchor, format: timeFormat)) »"))
                .accessibilityIdentifier("removeReminderButton")
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("reminderRow")
        }
        if loading {
            EditorRow(label: String(localized: "Rappels"), labelWidth: 84) {
                ProgressView().tint(Color.ink2)
                Spacer(minLength: 0)
            }
        } else if remindersFailed {
            EditorRow(label: String(localized: "Rappels"), labelWidth: 84) {
                Text("Impossible de lire les rappels.").plimailFont(14).foregroundStyle(Color.ink2)
                Spacer(minLength: 0)
            }
        } else if list.count < EventReminder.maximum {
            EditorRow(label: list.isEmpty ? String(localized: "Rappels") : " ", labelWidth: 84) {
                addReminderMenu(list)
            }
        }
    }

    /// The choices not taken yet: before the start for a timed event; for an all-day one, a time on the day itself
    /// (an instant, which a series cannot repeat) or the days before.
    private func addReminderMenu(_ list: [EventReminder]) -> some View {
        let anchor = reminderAnchor
        var choices: [EventReminder] = []
        if allDay {
            if editing?.isRecurring != true {
                choices.append(.at(anchor.addingTimeInterval(Double(EventReminder.sameDayMinute) * 60)))
            }
            choices += EventReminder.allDayPresets.map { .before(minutes: $0) }
        } else {
            choices = EventReminder.timedPresets.map { .before(minutes: $0) }
        }
        let open = choices.filter { !list.contains($0) }
        return ThemedMenu(actions: {
            open.map { choice in
                MenuAction(title: choice.label(allDay: allDay, start: anchor, format: timeFormat), symbol: "bell") {
                    remindersTouched = true
                    reminders = EventReminder.normalized(reminders + [choice], start: anchor)
                }
            }
        }) {
            HStack(spacing: 8) {
                Image(systemName: "plus").plimailFont(14, weight: .semibold)
                Text("Ajouter un rappel").plimailFont(15)
                Spacer(minLength: 0)
            }
            .foregroundStyle(Color.ink)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .disabled(open.isEmpty)
        .accessibilityIdentifier("addReminderMenu")
    }

    /// The event's own reminders when it is edited; the calendar's defaults for a new one.
    private func loadReminders() async {
        let store = self.store
        guard store.sample == nil else {
            savedReminders = []
            return
        }
        if let editing {
            do {
                let list = try await store.client.eventReminders(eventId: editing.eventId)
                let anchor = editing.allDay ? Calendar.current.startOfDay(for: editing.start) : editing.start
                savedReminders = EventReminder.normalized(list, start: anchor)
                if !remindersTouched { reminders = savedReminders ?? [] }
            } catch {
                remindersFailed = true
            }
        } else {
            defaults = (try? await store.client.reminderDefaults()) ?? [:]
            if !remindersTouched { reminders = defaults[calendarId] ?? [] }
        }
    }

    /// The calendars that can take an event, as the composer offers its senders.
    private var calendarMenu: some View {
        let chosen = calendars.first { $0.id == calendarId }
        return ThemedMenu(actions: {
            calendars.map { calendar in
                MenuAction(
                    title: calendar.name, dot: Color(accountHex: calendar.color) ?? Color.info,
                    checked: calendar.id == calendarId, identifier: "eventCalendar-\(calendar.name)"
                ) { calendarId = calendar.id }
            }
        }) {
            HStack(spacing: 8) {
                Circle()
                    .fill(chosen.flatMap { Color(accountHex: $0.color) } ?? Color.info)
                    .frame(width: 10, height: 10)
                Text(chosen?.name ?? "")
                    .plimailFont(15)
                    .foregroundStyle(Color.ink)
                    .lineLimit(1)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").plimailFont(12).foregroundStyle(Color.ink2)
            }
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .disabled(calendars.count < 2)
        .accessibilityLabel("Agenda : \(chosen?.name ?? "")")
        .accessibilityIdentifier("eventCalendarMenu")
    }

    private var chosenCalendar: CalendarInfo? { calendars.first { $0.id == calendarId } }

    /// "Couleur de l'agenda", then the colours the calendar offers; the one chosen is ringed. A colour the event
    /// already wears that the calendar does not offer (another client chose it) shows first, so the form says it.
    private func colorSwatches(_ offered: [String]) -> some View {
        let calendarHex = chosenCalendar?.color
        let worn: [String] = color.map { offered.contains($0) ? [] : [$0] } ?? []
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                swatch(
                    hex: calendarHex, selected: color == nil, label: String(localized: "Couleur de l'agenda"),
                    identifier: "eventColorCalendar", isCalendar: true
                ) { color = nil }
                ForEach(worn + offered, id: \.self) { hex in
                    swatch(hex: hex, selected: color == hex, label: EventPalette.name(of: hex), identifier: "eventColor\(hex)") {
                        color = hex
                    }
                }
            }
            .padding(.vertical, 6)
        }
        .scrollClipDisabled()
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Couleur")
    }

    /// One colour as a disc, ringed when chosen; the calendar's own one carries the calendar glyph.
    private func swatch(
        hex: String?, selected: Bool, label: String, identifier: String, isCalendar: Bool = false,
        choose: @escaping () -> Void
    ) -> some View {
        let fill = hex.flatMap { Color(accountHex: $0) } ?? Color.info
        return Button(action: choose) {
            ZStack {
                Circle().fill(fill).frame(width: 26, height: 26)
                if isCalendar {
                    Image(systemName: "calendar").plimailFont(12, weight: .semibold).foregroundStyle(Color.white)
                }
                Circle()
                    .stroke(selected ? Color.ink : Color.clear, lineWidth: 2)
                    .frame(width: 34, height: 34)
            }
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }

    /// After a change of calendar, a colour the new one does not offer goes back to the calendar's.
    private func keepOfferedColor() {
        guard let chosen = color, let offered = chosenCalendar?.eventColors, !offered.contains(chosen) else { return }
        // The colour the event already wears stays chosen while it stays in its calendar.
        if let editing, editing.calendarId == calendarId, editing.color == chosen { return }
        color = nil
    }

    /// "Début" or "Fin": the day and the time as two chips; a tap opens its picker under the row, in the page.
    @ViewBuilder
    private func whenRow(_ label: String, date: Binding<Date>, field: Field) -> some View {
        let lower = field == .end ? start : nil
        EditorRow(label: label, labelWidth: 84) {
            Spacer(minLength: 0)
            chip(date.wrappedValue.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).year()),
                 open: picking == .date(field)) { toggle(.date(field)) }
                .accessibilityLabel("\(label), \(date.wrappedValue.formatted(date: .complete, time: .omitted))")
                .accessibilityIdentifier("event\(field.rawValue)Date")
            if !allDay {
                chip(date.wrappedValue.formatted(date: .omitted, time: .shortened), open: picking == .time(field)) {
                    toggle(.time(field))
                }
                .accessibilityLabel("\(label), \(date.wrappedValue.formatted(date: .omitted, time: .shortened))")
                .accessibilityIdentifier("event\(field.rawValue)Time")
            }
        }
        if picking == .date(field) {
            picker(date, lower: lower, components: .date)
                .datePickerStyle(.graphical)
        } else if picking == .time(field) {
            picker(date, lower: lower, components: .hourAndMinute)
                .datePickerStyle(.wheel)
                .labelsHidden()
                .frame(maxWidth: .infinity)
        }
    }

    @ViewBuilder
    private func picker(_ date: Binding<Date>, lower: Date?, components: DatePickerComponents) -> some View {
        Group {
            if let lower {
                DatePicker("", selection: date, in: lower..., displayedComponents: components)
            } else {
                DatePicker("", selection: date, displayedComponents: components)
            }
        }
        .labelsHidden()
        .tint(Color.ink)
        .padding(.vertical, 4)
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private func chip(_ text: String, open: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(text)
                .plimailFont(15, digits: true)
                .foregroundStyle(Color.ink)
                .lineLimit(1)
                .padding(.horizontal, 10)
                .frame(height: 32)
                .background(open ? Color.selected : Color.surface2, in: RoundedRectangle(cornerRadius: 8))
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(open ? .isSelected : [])
    }

    private func toggle(_ next: Picking) {
        withAnimation(.snappy(duration: 0.25)) { picking = picking == next ? nil : next }
    }

    private enum Field: String {
        case start = "Start", end = "End"
    }

    /// The picker open under a row: one at a time, as in Calendar.
    private enum Picking: Equatable {
        case date(Field), time(Field)
    }

    /// Closed from here on: a save that fails while the sheet goes down is said outside of it.
    private func close() {
        opening.isOpen = false
        dismiss()
    }

    private func save() async {
        let store = self.store
        let model = self.model
        let opening = self.opening
        saving = true
        defer { saving = false }
        let change = NewEvent.ColorChange.between(
            original: editing?.color, chosen: color, isNew: editing == nil, offered: chosenCalendar?.eventColors != nil)
        let event = NewEvent(
            calendarId: calendarId, summary: summary.trimmingCharacters(in: .whitespaces), location: location,
            allDay: allDay, start: start, end: end, colorChange: change, reminders: shownReminders)
        let wanted = event.reminders
        let title: String = event.summary.isEmpty ? String(localized: "(sans titre)") : event.summary
        do {
            var remindersSaved = true
            var mail = EventMail.fine
            var savedId: String = editing?.eventId ?? UUID().uuidString
            if store.sample == nil {
                if let editing {
                    mail = try await store.client.update(eventId: editing.eventId, event)
                    // The event is saved: its reminders go by their own route, for the whole series as the form edits
                    // it. Unchanged, or never read, they are left as they are.
                    if let savedReminders, savedReminders != wanted {
                        do {
                            try await store.client.setEventReminders(eventId: editing.eventId, wanted, scope: "all")
                        } catch {
                            remindersSaved = false
                        }
                    }
                } else {
                    let creation = opening.creation { store.client.eventCreation(keptIn: store.moves) }
                    let made: MadeEvent = try await creation.save(event)
                    savedId = made.id
                    mail = made.mail
                    remindersSaved = made.remindersSaved
                }
            }
            created(SavedEvent(event, eventId: savedId, color: color, editing: editing))
            if let untold = mail.text(event: title) {
                // Both, when the reminders failed too.
                let reminders: String? = remindersSaved ? nil : String(localized: "Événement enregistré, mais pas ses rappels.")
                let parts: [String] = [untold, reminders].compactMap { $0 }
                store.show(parts.joined(separator: " "), isError: true, stays: true)
            } else if remindersSaved {
                store.show(editing == nil ? String(localized: "Événement ajouté") : String(localized: "Événement modifié"))
            } else {
                store.show(
                    String(localized: "Événement enregistré, mais pas ses rappels."), isError: true, stays: !opening.isOpen)
            }
            // Closed meanwhile, it would close the form opened since.
            if opening.isOpen { dismiss() }
        } catch let error where !opening.isOpen {
            // It also ends a session the server no longer knows.
            _ = model.failure((error as? CreateRemoved)?.cause ?? error)
            // The phone keeps it: it is made, or told, from there (`MovesBar`). « Create it again » would make two.
            if opening.isKept { return created(nil) }
            guard let late = opening.late(error) else { return }
            store.show(late.saveText(title, in: .agenda), isError: true, stays: true)
            if late != .failed { created(nil) }
        } catch let problem as CreateProblem {
            failure = problem.text(forContact: false)
            // It may be there already: the agenda under the form shows it.
            created(nil)
        } catch let removed as CreateRemoved {
            // It left the agenda under the form.
            created(nil)
            var parts: [String] = []
            // Why it is refused there tells what to change before the next save.
            if removed.isRefused, let reason = await refusal(removed.cause) { parts.append(reason) }
            parts.append(removed.text(forContact: false))
            failure = parts.joined(separator: " ")
        } catch {
            failure = await refusal(error)
        }
    }

    private func refusal(_ error: any Error) async -> String? {
        guard let refused = error as? PlimailError, refused.isColorUnavailable else { return model.failure(error) }
        // Another calendar of the user took it meanwhile: the colours offered are read again.
        if let fresh = try? await store.client.calendars() {
            let writable = fresh.filter { !$0.readOnly }
            if !writable.isEmpty { calendars = writable }
            keepOfferedColor()
        }
        return String(localized: "Cette couleur n'est plus disponible pour cet agenda : choisissez-en une autre.")
    }
}

/// An event: when and where, the answer to an invitation not answered yet, "Modifier" and "Supprimer".
private struct EventDetailSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.timeFormat) private var timeFormat
    let event: CalendarEvent
    let color: Color
    let canEdit: Bool
    let edit: () -> Void
    let delete: () -> Void
    let answer: (CalendarEvent.Answer) -> Void
    @State private var confirming = false

    var body: some View {
        // Scrolls, and opens to full height, when a long title or a large text size outgrows the 300 pt.
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(alignment: .top, spacing: 12) {
                    RoundedRectangle(cornerRadius: 2).fill(color).frame(width: 4)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(event.summary.isEmpty ? String(localized: "(sans titre)") : event.summary)
                            .plimailFont(20, weight: .semibold).foregroundStyle(Color.ink)
                        Text(event.start.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalizedFirst)
                            .plimailFont(14).foregroundStyle(Color.ink2).lineLimit(1)
                        Text(event.timeLabel(format: timeFormat)).plimailFont(14).foregroundStyle(Color.ink2).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .fixedSize(horizontal: false, vertical: true)
                if event.awaitsAnswer {
                    HStack(spacing: 8) {
                        AnswerButton(title: String(localized: "Accepter"), filled: true, tint: .onPrimary) { answer(.accepted) }
                        AnswerButton(title: String(localized: "Peut-être"), filled: false, tint: .ink) { answer(.tentative) }
                        AnswerButton(title: String(localized: "Refuser"), filled: false, tint: .warningInk) { answer(.declined) }
                    }
                }
                if canEdit {
                    Button(action: edit) {
                        Text("Modifier").plimailFont(16, weight: .semibold).foregroundStyle(Color.onPrimary)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(Color.primaryFill, in: RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("editEventButton")
                    Button { confirming = true } label: {
                        Text("Supprimer").plimailFont(16, weight: .medium).foregroundStyle(Color.warningInk)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("deleteEventButton")
                } else {
                    Text("Cet agenda est en lecture seule.").plimailFont(14).foregroundStyle(Color.ink2)
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Color.canvas)
        .presentationDetents([.height(event.awaitsAnswer ? 360 : 300), .large])
        .presentationBackground(Color.canvas)
        .themedConfirmation(String(localized: "Supprimer cet événement ?"), isPresented: $confirming) {
            [MenuAction(title: String(localized: "Supprimer"), role: .destructive, identifier: "confirmDeleteEvent", action: delete)]
        }
    }
}

#Preview("Agenda") {
    AgendaView().previewEnvironment()
}

#Preview("Nouvel événement") {
    NewEventSheet(calendars: SampleData.preview.calendars, day: .now) { _ in }
        .previewEnvironment()
}
