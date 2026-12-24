import Foundation
import Testing

@testable import PlimailKit

@Suite struct WebhookNames {
    @Test func aWebhookIsNeitherAPersonNorABot() {
        let message = { (webhook: Bool, webhookId: String?, botId: String?) in
            ChatMessage(
                id: "m", seq: "1", conversationId: "c", authorId: nil, authorName: "Camille Roy", webhook: webhook, text: "x",
                createdAt: Date(), botId: botId, webhookId: webhookId)
        }
        #expect(message(true, nil, nil).isWebhook)
        #expect(message(false, "w", nil).isWebhook)
        #expect(!message(true, nil, "b").isWebhook)
        #expect(!message(false, nil, nil).isWebhook)
    }
}
