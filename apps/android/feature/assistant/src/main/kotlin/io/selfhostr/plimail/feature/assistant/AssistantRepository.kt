package io.selfhostr.plimail.feature.assistant

import io.selfhostr.plimail.api.endpoints.AiApi
import io.selfhostr.plimail.api.models.AiConversation
import io.selfhostr.plimail.api.models.AiConversationBody
import io.selfhostr.plimail.api.models.AiConversationSummary
import io.selfhostr.plimail.api.models.AiResult
import io.selfhostr.plimail.api.models.AiRunBody
import io.selfhostr.plimail.api.models.AiSettings
import io.selfhostr.plimail.api.models.AiStoredMessage
import io.selfhostr.plimail.core.network.ApiException
import io.selfhostr.plimail.core.network.bodyOrThrow
import java.io.IOException
import javax.inject.Inject

class AssistantRepository @Inject constructor(private val ai: AiApi) {
    suspend fun settings(): AiSettings = ai.aiGetSettings().bodyOrThrow()

    suspend fun conversations(): List<AiConversationSummary> = ai.aiListConversations().bodyOrThrow().conversations

    suspend fun conversation(id: String): AiConversation = ai.aiGetConversation(id).bodyOrThrow()

    suspend fun create(messages: List<AiStoredMessage>): AiConversation = ai.aiCreateConversation(AiConversationBody(messages)).bodyOrThrow()

    suspend fun update(id: String, messages: List<AiStoredMessage>): AiConversation =
        ai.aiUpdateConversation(id, AiConversationBody(messages)).bodyOrThrow()

    suspend fun delete(id: String) {
        ai.aiDeleteConversation(id).bodyOrThrow()
    }

    suspend fun deleteAll() {
        ai.aiDeleteConversations().bodyOrThrow()
    }

    suspend fun run(body: AiRunBody): AiResult = ai.aiRun(body).bodyOrThrow()
}

/** Why the assistant did not answer, as the screens word it. */
enum class AssistantFailure { NotConfigured, Quota, Unreachable, Failed }

fun Throwable.toAssistantFailure(): AssistantFailure {
    val code = (this as? AiStreamException)?.code ?: (this as? ApiException)?.payload?.code
    return when {
        code == "ai_disabled" || code == "ai_not_configured" -> AssistantFailure.NotConfigured
        code == "ai_quota" || (this is ApiException && status == 429) -> AssistantFailure.Quota
        code == "ai_unreachable" || (this is IOException && this !is AiStreamException) -> AssistantFailure.Unreachable
        else -> AssistantFailure.Failed
    }
}

