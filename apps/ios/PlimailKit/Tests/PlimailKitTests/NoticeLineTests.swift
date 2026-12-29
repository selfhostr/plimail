import Testing

@testable import PlimailKit

private struct Notice: LinedNotice {
    var text: String
    var stays = true
    var isBack = false
}

@Suite struct NoticeLineTests {
    /// The texts from the one shown to the last one under it.
    private func texts(_ line: NoticeLine<Notice>) -> [String] {
        var line = line
        var texts: [String] = []
        while let notice = line.leave() { texts.append(notice.text) }
        return texts
    }

    @Test func aNoticeThatComesBackSaysSo() {
        var line = NoticeLine<Notice>()
        line.show(Notice(text: "a"))
        #expect(line.shown?.isBack == false)
        let replaced = line.show(Notice(text: "b", stays: false))
        #expect(replaced?.text == "a")
        #expect(line.shown?.text == "b" && line.shown?.isBack == false)
        let gone = line.leave()
        #expect(gone?.text == "b")
        #expect(line.shown?.text == "a" && line.shown?.isBack == true)
        line.leave()
        #expect(line.shown == nil)
    }

    @Test func aNoticeThatDoesNotStayIsNotKept() {
        var line = NoticeLine<Notice>()
        line.show(Notice(text: "a", stays: false))
        line.show(Notice(text: "b", stays: false))
        #expect(texts(line) == ["b"])
    }

    @Test func theSameTextIsThereOnce() {
        var line = NoticeLine<Notice>()
        line.show(Notice(text: "a"))
        line.show(Notice(text: "a"))
        #expect(texts(line) == ["a"])
        line.show(Notice(text: "b"))
        line.show(Notice(text: "a"))
        // Said again, it is news.
        #expect(line.shown?.isBack == false)
        #expect(texts(line) == ["a", "b"])
        // One that goes by itself does not take the place of the one that stays.
        line.show(Notice(text: "b", stays: false))
        #expect(texts(line) == ["b", "a", "b"])
    }

    @Test func threeStayAtMostAndTheOldestGoes() {
        var line = NoticeLine<Notice>()
        for text in ["a", "b", "c", "d"] { line.show(Notice(text: text)) }
        #expect(texts(line) == ["d", "c", "b"])
        line.show(Notice(text: "passing", stays: false))
        #expect(texts(line) == ["passing", "d", "c", "b"])
    }
}
