import Foundation
import Testing

@testable import PlimailKit

@Suite struct RoomsTests {
    private func rooms(_ json: String) throws -> [ChatRoom] {
        struct Body: Decodable { var rooms: [Lossy<ChatRoom>] }
        return try ChatCoding.decoder().decode(Body.self, from: Data(json.utf8)).rooms.compactMap(\.value)
    }

    private static let room = """
        {"id":"r1","name":"Cafe","access":"org","limit":null,"createdBy":"u1","canJoin":true,"canManage":true,
         "memberIds":[],"participants":[
           {"identity":"u2","kind":"member","userId":"u2","name":"Camille","joinedAt":"2026-12-22T10:00:00.000Z","muted":true,"sharingScreen":false},
           {"identity":"bot:7","kind":"bot","userId":null,"name":"DJ","joinedAt":"2026-12-22T10:01:00.000Z","muted":false,"sharingScreen":true}]}
        """

    @Test func aRoomDecodesWithItsPeople() throws {
        let list = try rooms(#"{"rooms":[\#(Self.room)]}"#)
        #expect(list.count == 1)
        let room = list[0]
        #expect(room.canJoin && room.canManage && room.access == .org && room.limit == nil)
        #expect(room.participants.map(\.name) == ["Camille", "DJ"])
        #expect(room.participants[0].muted && room.participants[1].kind == .bot && room.participants[1].userId == nil)
        #expect(room.sharers.map(\.identity) == ["bot:7"])
        #expect(room.occupancy == nil && room.capacity == 50)
    }

    @Test func theCameraFieldIsReadAndMissingMeansOff() throws {
        let json = """
            {"rooms":[{"id":"r1","name":"Cafe","canJoin":true,"participants":[
              {"identity":"u1","name":"A","camera":true},{"identity":"u2","name":"B"},
              {"identity":"u3","name":"C","camera":"yes"}]}]}
            """
        let room = try rooms(json)[0]
        #expect(room.participants.map(\.camera) == [true, false, false])
        #expect(room.cameras.map(\.identity) == ["u1"])
        // An older server's own sample (no camera field at all).
        #expect(try rooms(#"{"rooms":[\#(Self.room)]}"#)[0].cameras.isEmpty)
    }

    @Test func aLimitedRoomShowsItsCount() throws {
        let json = #"{"rooms":[{"id":"r2","name":"Petit","access":"members","limit":3,"canJoin":false,"canManage":false}]}"#
        let room = try rooms(json)[0]
        #expect(room.occupancy?.count == 0 && room.occupancy?.limit == 3)
        #expect(!room.canJoin && room.participants.isEmpty && room.memberIds.isEmpty)
    }

    @Test func anUnknownAccessIsALockAndABrokenRoomIsDropped() throws {
        let json = """
            {"rooms":[{"id":"r3","name":"Neuf","access":"galaxy","canJoin":true,"canManage":false},
                      {"name":"sans id"},
                      {"id":"r4","name":"Ok","access":"hidden","canJoin":true,"canManage":false,"participants":[{"nope":1}]}]}
            """
        let list = try rooms(json)
        #expect(list.map(\.id) == ["r3", "r4"])
        #expect(list[0].access == .members)
        #expect(list[1].participants.isEmpty)
    }

    @Test func fullMeansNoPlaceLeft() {
        let people = [ChatRoomParticipant(identity: "a", name: "A"), ChatRoomParticipant(identity: "b", name: "B")]
        #expect(ChatRoom(id: "r", name: "x", limit: 2, participants: people).isFull)
        #expect(!ChatRoom(id: "r", name: "x", limit: 3, participants: people).isFull)
        #expect(!ChatRoom(id: "r", name: "x", participants: people).isFull)
    }

    @Test func roomsAreSortedByNameWithoutCaseOrAccents() {
        let list = ChatRoom.sorted([ChatRoom(id: "1", name: "zèbre"), ChatRoom(id: "2", name: "Alpha"), ChatRoom(id: "3", name: "école")])
        #expect(list.map(\.id) == ["2", "3", "1"])
    }

    @Test func theFeatureFlagIsOffWhenAbsent() throws {
        func features(_ json: String) throws -> ChatFeatures {
            try JSONDecoder().decode(ChatFeatures.self, from: Data(json.utf8))
        }
        #expect(try !features(#"{"gifs":false,"maxAttachmentBytes":1}"#).rooms)
        #expect(try !features(#"{"rooms":false}"#).rooms)
        #expect(try features(#"{"rooms":true}"#).rooms)
        #expect(!ChatFeatures().rooms)
    }

    @Test func theRoomsFrameIsAHintAndOtherKindsStayHarmless() {
        func parse(_ json: String) -> LiveEvent? { LiveEvent.parse(Data(json.utf8)) }
        #expect(parse(#"{"type":"chat","kind":"rooms"}"#) == .chat(.roomsChanged))
        #expect(parse(#"{"type":"chat","kind":"rooms","extra":1}"#) == .chat(.roomsChanged))
        #expect(parse(#"{"type":"chat","kind":"something-new"}"#) == nil)
    }

    @Test func aNameAndALimitAreCheckedBeforeTheServerIs() {
        #expect(ChatRoomRules.cleanName("  Café  ") == "Café")
        #expect(ChatRoomRules.cleanName("   ") == nil)
        #expect(ChatRoomRules.cleanName(String(repeating: "a", count: 81)) == nil)
        #expect(ChatRoomRules.cleanName(String(repeating: "a", count: 80)) != nil)
        #expect(ChatRoomRules.parseLimit("") == .some(nil))
        #expect(ChatRoomRules.parseLimit(" 12 ") == .some(12))
        #expect(ChatRoomRules.parseLimit("1") == nil)
        #expect(ChatRoomRules.parseLimit("51") == nil)
        #expect(ChatRoomRules.parseLimit("deux") == nil)
    }

    @Test func theRoomErrorsAreSaidInFrench() {
        #expect(ChatAPIError(status: 409, code: "chat_room_exists").text == "Un salon porte déjà ce nom.")
        #expect(ChatAPIError(status: 403, code: "chat_room_manager_required").text.contains("créateur du salon"))
        #expect(ChatAPIError(status: 409, code: "chat_room_full").text == "Le salon est plein.")
    }

    @Test func joinFailuresMapToWhatTheUserIsTold() {
        func reason(_ status: Int, _ code: String?) -> CallEndReason {
            CallEndReason.forJoin(ChatAPIError(status: status, code: code))
        }
        #expect(reason(403, "chat_room_forbidden") == .forbidden)
        #expect(reason(409, "chat_room_full") == .full)
        #expect(reason(429, "rate_limited") == .rateLimited)
        #expect(reason(429, nil) == .rateLimited)
        #expect(reason(502, "chat_rooms_unreachable") == .unreachable)
        #expect(reason(404, "chat_not_found") == .notFound)
        #expect(reason(404, "chat_rooms_unavailable") == .unavailable)
        #expect(reason(500, nil) == .unreachable)
        #expect(reason(400, nil) == .failed)
        #expect(CallEndReason.forJoin(PlimailError.unauthorized(nil)) == .signedOut)
        #expect(CallEndReason.forJoin(URLError(.notConnectedToInternet)) == .unreachable)
    }
}
