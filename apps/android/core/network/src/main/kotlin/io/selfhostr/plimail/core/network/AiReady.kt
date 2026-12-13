package io.selfhostr.plimail.core.network

import io.selfhostr.plimail.api.models.AiSettings

/**
 * Whether the assistant can run for this user, the web's rule: turned on, and either the instance's own account is
 * offered (`source` instance, `instance` set only when it is ready) or the user's provider has what it needs
 * (a stored key, an address, a model). Anything else hides the assistant.
 */
fun AiSettings.isReady(): Boolean {
    if (source == AiSettings.Source.INSTANCE) return enabled && instance != null
    val provider = providers.firstOrNull { it.id == this.provider } ?: return false
    return enabled &&
        (!provider.needsKey || hasKey) &&
        (!provider.needsBaseUrl || !baseUrl.isNullOrBlank()) &&
        (provider.defaultModel != null || !model.isNullOrBlank())
}
