import Foundation
import Testing

@testable import PlimailKit

/// One phone and one server, over several runs of the app: a new `Run` has nothing of the one before but what is on the disk.
@MainActor
private final class Phone {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("moves-\(UUID().uuidString)", isDirectory: true)
    let server: CreatingServer
    var now = Date.now

    init(_ server: CreatingServer = CreatingServer(lose: 3)) { self.server = server }

    deinit { try? FileManager.default.removeItem(at: root) }

    @MainActor
    final class Run {
        let moves: KeptMoves
        let client: PlimailClient
        var said: [KeptMoves.Said] = []
        var isOpen = true

        init(_ phone: Phone, user: String, url: String) {
            client = PlimailClient(serverURL: URL(string: url)!, store: InMemoryCredentialStore(), transport: phone.server)
            moves = KeptMoves(root: phone.root, client: client, userId: user, now: { phone.now })
            moves.say = { self.said.append($0) }
        }

        func creation() -> CreateOnce<NewEvent, MadeEvent> {
            var steps = client.eventSteps()
            steps.moves = moves.keeping
            return CreateOnce(steps: steps, pauses: quick)
        }

        func resume(retrying: Bool = false) async { await moves.resume(retrying: retrying) { self.isOpen } }
    }

    func run(user: String = "u1", url: String = "https://mail.example.org") -> Run { Run(self, user: user, url: url) }

    /// The files on the phone, whoever's.
    var records: Int {
        let all = FileManager.default.enumerator(atPath: root.path)?.allObjects as? [String] ?? []
        return all.filter { $0.hasSuffix(".json") }.count
    }

    /// The event was made by a try without an answer, then wanted on another account: the app ends as `kill` says.
    func endsWhileMoving(_ kill: CreatingServer.Kill, _ wanted: NewEvent = coffee("other")) async -> CreateOnce<NewEvent, MadeEvent> {
        let creation = run().creation()
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("work")) }
        server.killApp(kill)
        await #expect(throws: (any Error).self) { try await creation.save(wanted) }
        #expect(records == 1)
        server.setDown(false)
        return creation
    }
}

private let quick: [Duration] = [.milliseconds(1), .milliseconds(1)]
private let deletion = "calendar_deleteEvent"
private let creating = "calendar_createEvent"

private func coffee(_ calendar: String, _ summary: String = "Café", reminders: [EventReminder] = []) -> NewEvent {
    let start = Date(timeIntervalSince1970: 1_796_000_000.123)
    return NewEvent(
        calendarId: calendar, summary: summary, allDay: false, start: start, end: start.addingTimeInterval(3600), reminders: reminders)
}

@MainActor @Suite struct KeptMovesTests {
    @Test(arguments: [true, false]) func killedAfterTheDeleteItIsCreatedOnceWithTheKeptKey(_ isAnswered: Bool) async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(isAnswered ? .before(creating) : .after(deletion), coffee("other", reminders: [.before(minutes: 10)]))
        #expect(phone.server.items.isEmpty)
        let run = phone.run()
        let kept = try #require(run.moves.left().first)
        await run.resume()
        #expect(phone.server.items.count == 1 && phone.server.madeCount == 2)
        #expect(phone.server.items["item-2"]?["calendarId"] as? String == "other")
        #expect(phone.server.keys.last == kept.progress.key.value)
        #expect(phone.server.remindersCount("item-2") == 1)
        #expect(run.said == [.made(title: "Café", mail: .fine, remindersSaved: true)])
        #expect(phone.records == 0 && run.moves.notices.isEmpty)
    }

    @Test func killedAfterTheCreationItIsNotMadeTwice() async throws {
        let phone = Phone()
        let creation = phone.run().creation()
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("work")) }
        // Killed once the creation that follows the delete arrived.
        phone.server.killApp(.after(creating))
        await #expect(throws: CreateRemoved.self) { try await creation.save(coffee("other")) }
        phone.server.setDown(false)
        #expect(phone.server.madeCount == 2 && phone.records == 1)
        let sent = phone.server.keys.last
        let run = phone.run()
        #expect(run.moves.left().first?.progress.step == .creating)
        await run.resume()
        #expect(phone.server.madeCount == 2 && phone.server.items.count == 1)
        #expect(phone.server.keys.last == sent)
        #expect(phone.records == 0 && run.moves.notices.isEmpty)
    }

    @Test func killedBeforeTheDeleteArrivedNothingIsDeletedNorCreated() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.before(deletion))
        let run = phone.run()
        await run.resume()
        #expect(Array(phone.server.items.keys) == ["item-1"] && phone.server.madeCount == 1)
        #expect(!phone.server.asked.contains(deletion))
        let notice = try #require(run.moves.notices.first)
        #expect(notice.notice == .stillThere)
        #expect(notice.words?.fr == "« Café » n'a pas changé d'agenda : l'événement est toujours dans son premier agenda.")
        // Told again at the next launch, until it is closed.
        let next = phone.run()
        await next.resume()
        #expect(next.moves.notices.map(\.notice) == [.stillThere])
        await next.moves.dismiss(try #require(next.moves.notices.first))
        #expect(phone.records == 0 && next.moves.notices.isEmpty)
    }

    @Test func aDeleteThatArrivesAfterItWasSaidToBeThereIsToldAndNothingIsCreated() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.before(deletion))
        let run = phone.run()
        await run.resume()
        phone.server.deleteAll()
        // Closed at that moment: the person learns it all the same.
        await run.moves.dismiss(try #require(run.moves.notices.first))
        #expect(run.moves.notices.map(\.notice) == [.removed])
        await run.resume()
        #expect(phone.server.madeCount == 1 && phone.records == 1)
    }

    @Test func stillThereItsFormOpensAgainAndMovesIt() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.before(deletion))
        let run = phone.run()
        await run.resume()
        let move = try #require(run.moves.notices.first)
        #expect(move.notice == .stillThere)
        let creation = run.moves.creation(of: move, pauses: quick)
        #expect(run.moves.notices.isEmpty, "its form is open")
        #expect(try await creation.save(move.content).id == "item-2")
        #expect(Array(phone.server.items.keys) == ["item-2"] && phone.server.madeCount == 2)
        #expect(phone.server.items["item-2"]?["calendarId"] as? String == "other")
        #expect(phone.records == 0 && run.moves.notices.isEmpty)
    }

    @Test func stillThereItsFormCanLeaveItInItsCalendar() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.before(deletion))
        let run = phone.run()
        await run.resume()
        let creation = run.moves.creation(of: try #require(run.moves.notices.first), pauses: quick)
        #expect(try await creation.save(coffee("work", "Thé")).id == "item-1")
        #expect(phone.server.items["item-1"]?["summary"] as? String == "Thé" && phone.server.madeCount == 1)
        #expect(!phone.server.asked.contains(deletion) && phone.records == 0)
    }

    @Test func stillThereItsFormClosedWithoutASaveSaysSoAgain() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.before(deletion))
        let run = phone.run()
        await run.resume()
        let move = try #require(run.moves.notices.first)
        let form = OpenForm<NewEvent, MadeEvent>()
        _ = form.creation { run.moves.creation(of: move, pauses: quick) }
        form.isOpen = false
        await run.resume()
        #expect(run.moves.notices.map(\.notice) == [.stillThere] && phone.records == 1)
        #expect(Array(phone.server.items.keys) == ["item-1"])
    }

    @Test func movedAgainFromItsFormAndKilledItIsEnded() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.before(deletion))
        let run = phone.run()
        await run.resume()
        let move = try #require(run.moves.notices.first)
        let creation = run.moves.creation(of: move, pauses: quick)
        phone.server.killApp(.after(deletion))
        await #expect(throws: (any Error).self) { try await creation.save(move.content) }
        phone.server.setDown(false)
        #expect(phone.server.items.isEmpty && phone.records == 1)
        let next = phone.run()
        await next.resume()
        #expect(Array(phone.server.items.keys) == ["item-2"] && phone.server.madeCount == 2)
        #expect(phone.records == 0 && next.moves.notices.isEmpty)
    }

    /// Its delete arrived late, and the form was open: with the key that made it known or forgotten, no second event by itself.
    @Test(arguments: [true, false]) func goneWhileItsFormIsOpen(_ isKeyKnown: Bool) async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.before(deletion))
        let run = phone.run()
        await run.resume()
        if !isKeyKnown { phone.now += 30 * 86_400 }
        let move = try #require(run.moves.notices.first)
        let creation = run.moves.creation(of: move, pauses: quick)
        phone.server.deleteAll()
        if !isKeyKnown {
            await #expect(throws: CreateProblem.cannotTell) { try await creation.save(move.content) }
            #expect(phone.server.items.isEmpty && phone.records == 1)
        }
        #expect(try await creation.save(move.content).id == "item-2")
        #expect(phone.server.items.count == 1 && phone.records == 0)
    }

    @Test func anEventUnderAnotherIdOrThatCannotBeReadIsNotMissing() async throws {
        for hides in [true, false] {
            let phone = Phone()
            _ = await phone.endsWhileMoving(.before(deletion))
            if hides { phone.server.hideReminders() } else { phone.server.renumber() }
            let run = phone.run()
            await run.resume()
            #expect(phone.server.items.count == 1 && phone.server.madeCount == 1)
            #expect(run.moves.notices.map(\.notice) == [.stillThere])
        }
    }

    @Test func somebodyElseOrAnotherServerErasesItUnread() async throws {
        for (user, url) in [("u2", "https://mail.example.org"), ("u1", "https://other.example.org")] {
            let phone = Phone()
            let old = await phone.endsWhileMoving(.after(deletion))
            let before = phone.server.asked.count
            KeptMoves.keepOnly(root: phone.root, server: URL(string: url)!, userId: user)
            #expect(phone.records == 0)
            let run = phone.run(user: user, url: url)
            await run.resume()
            #expect(run.moves.left().isEmpty && run.moves.notices.isEmpty && run.said.isEmpty)
            #expect(phone.server.asked.count == before && phone.server.items.isEmpty)
            // The save of the person before, still going on, writes nothing any more.
            _ = try? await old.save(coffee("other"))
            #expect(phone.records == 0)
        }
    }

    @Test func evenLeftOnThePhoneItIsNotReadForSomebodyElse() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        let run = phone.run(user: "u2")
        await run.resume()
        #expect(run.moves.left().isEmpty && phone.server.items.isEmpty)
    }

    @Test func theSamePersonBackAfterARefusedSessionFindsIt() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        KeptMoves.keepOnly(root: phone.root, server: URL(string: "https://mail.example.org")!, userId: "u1")
        await phone.run().resume()
        #expect(phone.server.items.count == 1 && phone.records == 0)
    }

    @Test func signingOutAnywayErasesIt() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        phone.server.setDown(true)
        let run = phone.run()
        let start = ContinuousClock.now
        await run.moves.finish(within: .milliseconds(200)) { true }
        #expect(start.duration(to: .now) < .seconds(3))
        #expect(run.moves.left().count == 1)
        KeptMoves.purge(root: phone.root)
        phone.server.setDown(false)
        #expect(phone.records == 0)
        await phone.run().resume()
        #expect(phone.server.items.isEmpty)
    }

    @Test func aSignOutFirstEndsWhatItCan() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        let run = phone.run()
        await run.moves.finish { true }
        #expect(run.moves.left().isEmpty && phone.server.items.count == 1)
        // One that is still where it was loses nothing: no question.
        let other = Phone()
        _ = await other.endsWhileMoving(.before(deletion))
        let second = other.run()
        await second.moves.finish { true }
        #expect(second.moves.left().isEmpty && other.server.items.count == 1)
    }

    @Test func aLockedAppReadsAndSendsNothing() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        let asked = phone.server.asked.count
        let run = phone.run()
        run.isOpen = false
        await run.resume()
        #expect(phone.server.asked.count == asked && run.moves.notices.isEmpty && run.said.isEmpty)
        run.isOpen = true
        await run.resume()
        #expect(phone.server.items.count == 1)
    }

    @Test func lockedMeanwhileItStopsBeforeTheNextRequest() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        let run = phone.run()
        var questions = 0
        // Open for the pass, the start of the move and nothing after its first request.
        await run.moves.resume {
            questions += 1
            return questions <= 2
        }
        #expect(phone.server.items.isEmpty && phone.records == 1 && run.moves.notices.isEmpty)
    }

    @Test func withoutANetworkNothingIsConcluded() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        phone.server.setDown(true)
        let run = phone.run()
        await run.resume()
        #expect(phone.records == 1 && run.moves.notices.isEmpty && run.said.isEmpty)
        phone.server.setDown(false)
        phone.server.refuseCreations(503)
        await run.resume()
        #expect(phone.records == 1 && run.moves.notices.isEmpty)
        phone.server.refuseCreations(nil)
        await run.resume()
        #expect(phone.server.items.count == 1 && phone.records == 0)
    }

    @Test func notWrittenNothingIsDeleted() async throws {
        let phone = Phone()
        // A file where the folder should be.
        try Data().write(to: phone.root)
        let creation = phone.run().creation()
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("work")) }
        await #expect(throws: CreateProblem.notKept) { try await creation.save(coffee("other")) }
        #expect(!phone.server.asked.contains(deletion) && phone.server.items.count == 1)
    }

    @Test func aRecordThatCannotBeReadIsLeftAlone() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        let run = phone.run()
        let kept = try #require(run.moves.left().first)
        let folder = KeptMoveStore(root: phone.root, server: run.client.serverURL, userId: "u1").directory
        let file = folder.appendingPathComponent("\(kept.id.uuidString).json")
        let whole = try Data(contentsOf: file)
        let later = try #require(String(data: whole, encoding: .utf8)).replacingOccurrences(of: #""format":1"#, with: #""format":2"#)
        for damaged in [Data(), Data("{".utf8), whole.prefix(whole.count / 2), Data(later.utf8)] {
            try damaged.write(to: file)
            await run.resume()
            #expect(run.moves.left().isEmpty && run.moves.notices.isEmpty)
        }
        #expect(phone.server.items.isEmpty)
    }

    @Test func anOldKeyOrAServerWithoutKeysCreatesNothingByItself() async throws {
        for isOld in [true, false] {
            for (kill, notice) in [(CreatingServer.Kill.after(deletion), KeptMove.Notice.removed), (.after(creating), .unsure)] {
                let phone = Phone(CreatingServer(lose: 3))
                let creation = phone.run().creation()
                await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("work")) }
                phone.server.killApp(kill)
                await #expect(throws: (any Error).self) { try await creation.save(coffee("other")) }
                phone.server.setDown(false)
                if isOld { phone.now = Date.now.addingTimeInterval(29.1 * 86_400) } else { phone.server.setTakesKeys(false) }
                let made = phone.server.madeCount
                let sent = phone.server.keys.count
                let run = phone.run()
                await run.resume()
                await run.resume()
                #expect(phone.server.keys.count == sent && phone.server.madeCount == made)
                #expect(run.moves.notices.map(\.notice) == [notice])
            }
        }
    }

    @Test func aRefusalIsToldAndTheReopenedFormKeepsTheKey() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        phone.server.refuseCreations(403)
        let run = phone.run()
        await run.resume()
        #expect(run.moves.notices.map(\.notice) == [.removed])
        #expect(run.moves.notices.first?.words?.fr.hasSuffix("Enregistrez-le de nouveau.") == true)
        phone.server.refuseCreations(nil)
        // Told: the person decides, at the next launch too.
        let next = phone.run()
        await next.resume()
        #expect(phone.server.items.isEmpty)
        let move = try #require(next.moves.notices.first)
        let form = OpenForm<NewEvent, MadeEvent>()
        let creation = form.creation { next.moves.creation(of: move, pauses: quick) }
        #expect(next.moves.notices.isEmpty, "its form is open")
        var typed = move.content
        typed.summary = "Café noir"
        #expect(try await creation.save(typed).id == "item-2")
        #expect(phone.server.keys.last == move.progress.key.value)
        #expect(phone.server.items["item-2"]?["summary"] as? String == "Café noir")
        #expect(phone.records == 0)
    }

    @Test func aCreationThatArrivedIsBroughtToTheReopenedForm() async throws {
        let phone = Phone()
        let creation = phone.run().creation()
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("work")) }
        phone.server.killApp(.after(creating))
        await #expect(throws: CreateRemoved.self) { try await creation.save(coffee("other")) }
        // Another title was typed, and its save never left.
        await #expect(throws: CreateRemoved.self) { try await creation.save(coffee("other", "Thé")) }
        phone.server.setDown(false)
        let run = phone.run()
        await run.resume()
        #expect(run.moves.notices.map(\.notice) == [.unsure])
        let notice = try #require(run.moves.notices.first)
        let again = run.moves.creation(of: notice, pauses: quick)
        #expect(try await again.save(coffee("other", "Thé")).id == "item-2")
        #expect(phone.server.items.count == 1 && phone.server.madeCount == 2)
        #expect(phone.server.items["item-2"]?["summary"] as? String == "Thé")
    }

    @Test func madeThenDeletedItIsTold() async throws {
        let phone = Phone()
        let creation = phone.run().creation()
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("work")) }
        phone.server.killApp(.after(creating))
        await #expect(throws: CreateRemoved.self) { try await creation.save(coffee("other")) }
        phone.server.setDown(false)
        phone.server.deleteAll()
        let run = phone.run()
        await run.resume()
        #expect(run.moves.notices.map(\.notice) == [.removed] && phone.server.items.isEmpty && phone.records == 1)
    }

    @Test func aFormThatIsOpenIsLeftAloneAndOneThatClosesIsEnded() async throws {
        let phone = Phone()
        let run = phone.run()
        let form = OpenForm<NewEvent, MadeEvent>()
        let creation = form.creation { run.creation() }
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("work")) }
        phone.server.killApp(.after(deletion))
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("other")) }
        #expect(form.isKept)
        phone.server.setDown(false)
        await run.resume()
        #expect(phone.server.items.isEmpty, "the form is still open")
        var woken = 0
        run.moves.wake = { woken += 1 }
        form.isOpen = false
        #expect(woken == 1)
        phone.server.setDown(true)
        await run.resume()
        await run.resume()
        #expect(run.said.count == 1, "said once: it goes on")
        phone.server.setDown(false)
        await run.resume()
        #expect(phone.server.items.count == 1 && phone.records == 0)
    }

    @Test func aMoveThatEndsLeavesNothing() async throws {
        let phone = Phone()
        let creation = phone.run().creation()
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("work")) }
        #expect(phone.records == 0, "nothing is moved yet")
        #expect(try await creation.save(coffee("other")).id == "item-2")
        #expect(phone.records == 0)
    }

    @Test func aRefusedDeleteLeavesNothing() async throws {
        let phone = Phone()
        let run = phone.run()
        var steps = run.client.eventSteps()
        steps.moves = run.moves.keeping
        steps.remove = { _ in throw PlimailError.rejected("forbidden", message: nil) }
        let creation = CreateOnce(steps: steps, pauses: quick)
        await #expect(throws: CreateProblem.noAnswer) { try await creation.save(coffee("work")) }
        await #expect(throws: PlimailError.self) { try await creation.save(coffee("other")) }
        #expect(phone.records == 0 && phone.server.items.count == 1)
    }

    @Test func aCreationWithoutAKeyIsNeverSentAgainByItself() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        phone.server.setTakesKeys(false)
        let run = phone.run()
        await run.resume()
        phone.server.killApp(.after(creating))
        let notice = try #require(run.moves.notices.first)
        let creation = run.moves.creation(of: notice, pauses: quick)
        await #expect(throws: CreateRemoved.self) { try await creation.save(coffee("other")) }
        phone.server.setDown(false)
        phone.server.setTakesKeys(true)
        let made = phone.server.madeCount
        let next = phone.run()
        await next.resume(retrying: true)
        #expect(next.moves.notices.map(\.notice) == [.unsure] && phone.server.madeCount == made)
    }

    @Test func anAllDayEventKeepsItsDaysInAnotherZone() throws {
        var bern = Calendar(identifier: .gregorian)
        bern.timeZone = try #require(TimeZone(identifier: "Europe/Zurich"))
        let day = try #require(bern.date(from: DateComponents(year: 2027, month: 3, day: 4)))
        let event = NewEvent(calendarId: "work", summary: "Foire", allDay: true, start: day, end: day, timeZone: "Europe/Zurich")
        let tokyo = event.shown(in: try #require(TimeZone(identifier: "Asia/Tokyo")))
        #expect(event.apiDates() == ("2027-03-04", "2027-03-05"))
        #expect(tokyo.apiDates() == ("2027-03-04", "2027-03-05"))
        #expect(tokyo.start != event.start && tokyo.timeZone == "Asia/Tokyo")
    }

    @Test func whatASignOutSaysNamesNothingOnTheLockScreen() async throws {
        let phone = Phone()
        _ = await phone.endsWhileMoving(.after(deletion))
        let move = try #require(phone.run().moves.left().first)
        #expect(
            KeptMove.leaving([move], isLocked: false).fr
                == "« Café » est en cours de déplacement et n'est pas encore enregistré. Si vous vous déconnectez maintenant, il sera perdu.")
        #expect(!KeptMove.leaving([move], isLocked: true).fr.contains("Café"))
        #expect(KeptMove.leaving([move, move], isLocked: false).en.hasPrefix("2 events are being moved"))
    }
}
