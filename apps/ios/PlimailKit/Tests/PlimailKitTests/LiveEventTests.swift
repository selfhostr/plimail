import Foundation
import Testing

@testable import PlimailKit

@Suite struct LiveEventTests {
    private func parse(_ json: String) -> LiveEvent? { LiveEvent.parse(Data(json.utf8)) }

    @Test func flagsCarryOnlyWhatChanged() {
        let event = parse(#"{"type":"message_flags","changes":[{"id":"m1","is_read":true},{"id":"m2","is_starred":false,"labels":["l"]}]}"#)
        #expect(
            event == .flags([
                .init(id: "m1", isRead: true), .init(id: "m2", isStarred: false, labels: ["l"]),
            ]))
    }

    @Test func movesDeletesAndSyncsMakeTheListsReadAgain() {
        for type in ["sync_complete", "flags_synced", "folder_updated", "folders_synced", "folder_emptied"] {
            #expect(parse(#"{"type":"\#(type)","accountId":"a"}"#) == .mailboxChanged)
        }
    }

    @Test func newMailAndConnectedAreKept() {
        #expect(parse(#"{"type":"new_messages","accountId":"a","folder":"INBOX"}"#) == .newMessages(accountId: "a"))
        #expect(parse(#"{"type":"connected"}"#) == .connected)
    }

    @Test func noiseIsIgnored() {
        #expect(parse(#"{"type":"pong"}"#) == nil)
        #expect(parse(#"{"type":"folder_counts","accountId":"a"}"#) == nil)
        #expect(parse(#"{"type":"message_flags","changes":[]}"#) == nil)
        #expect(parse("not json") == nil)
    }
}
