public import Foundation

extension PlimailClient {
    /// The bots of the organisation and its bot channel. A bot the app cannot read is left out, the others stay.
    public func chatBots() async throws -> ChatBotList {
        struct Body: Decodable {
            var bots: [Lossy<ChatBot>]
            var channelId: String?

            private enum CodingKeys: String, CodingKey { case bots, channelId }

            init(from decoder: any Decoder) throws {
                let c = try decoder.container(keyedBy: CodingKeys.self)
                bots = try c.decodeIfPresent([Lossy<ChatBot>].self, forKey: .bots) ?? []
                channelId = try c.decodeIfPresent(String.self, forKey: .channelId)
            }
        }
        let data = try await manageCall("GET", ["chat", "bots"], coded: true)
        let body = try ChatCoding.decoder().decode(Body.self, from: data)
        let bots = body.bots.compactMap(\.value).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        return ChatBotList(bots: bots, channelId: body.channelId)
    }
}
