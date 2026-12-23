package io.selfhostr.plimail.feature.chat

import io.selfhostr.plimail.core.designsystem.DECORATION_IDS
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

// Choosing one's own decoration (specs/api/chat-decorations.md, the web's DecorationPicker). Pure rules, tested on the JVM.

/** `chat.wearDecoration` 200. */
@Serializable
internal data class WornDecoration(val decoration: String? = null)

/** What wearing a decoration came to. */
internal sealed interface DecorationWear {
    /** Done: [id] is now worn (null: none). */
    data class Worn(val id: String?) : DecorationWear

    /** `409 decoration_taken`: someone else has it; [by] is that person's id when the caller may know of them. */
    data class Taken(val by: String?) : DecorationWear
}

@Serializable
private data class TakenBody(val code: String? = null, val takenBy: TakenBy? = null)

@Serializable
private data class TakenBy(val userId: String? = null)

private val lenient = Json { ignoreUnknownKeys = true; coerceInputValues = true }

/** The `decoration_taken` answer of a 409 body, or null when the body says something else. */
internal fun parseDecorationTaken(body: String?): DecorationWear.Taken? {
    if (body.isNullOrBlank()) return null
    val parsed = runCatching { lenient.decodeFromString(TakenBody.serializer(), body) }.getOrNull() ?: return null
    return if (parsed.code == "decoration_taken") DecorationWear.Taken(parsed.takenBy?.userId?.takeIf { it.isNotBlank() }) else null
}

/** Somebody who wears a decoration the caller may know of: what the picker shows in its place. */
internal data class DecorationHolder(val userId: String, val name: String, val photoUrl: String?)

/** A decoration of the picker. */
internal sealed interface DecorationCell {
    val id: String

    /** Free to take. */
    data class Free(override val id: String) : DecorationCell

    /** The one the user wears. */
    data class Mine(override val id: String) : DecorationCell

    /** Worn by someone else: [holder] when the caller knows of them, else « déjà prise ». */
    data class Taken(override val id: String, val holder: DecorationHolder?) : DecorationCell
}

/**
 * The cells of the picker, in the order of [available] (an id the app does not know is left out). A decoration worn by
 * someone else is [DecorationCell.Taken], with that person when [members] says who, else the bare "taken" of [taken]
 * (an external person, or an older directory). The user's own [worn] stays selectable whatever the lists say.
 */
internal fun decorationCells(
    available: List<String>,
    worn: String?,
    myId: String?,
    members: List<ChatMember>,
    taken: Set<String>,
): List<DecorationCell> = available.filter { it in DECORATION_IDS }.distinct().map { id ->
    val holder = members.firstOrNull { m -> m.decoration == id && !m.id.equals(myId, ignoreCase = true) }
    when {
        worn == id -> DecorationCell.Mine(id)
        holder != null -> DecorationCell.Taken(id, DecorationHolder(holder.id, holder.label, holder.photoUrl))
        id in taken -> DecorationCell.Taken(id, null)
        else -> DecorationCell.Free(id)
    }
}

/** What the picker tells after a refusal or a failure. */
sealed interface DecorationNotice {
    /** `409`: [name] took it (null: nobody the caller knows of). */
    data class JustTaken(val name: String?) : DecorationNotice

    data object Failed : DecorationNotice
}

/** The name to put in « <name> just took it » for a 409's `takenBy`, from the members. */
internal fun takenByName(by: String?, members: List<ChatMember>): String? =
    by?.let { id -> members.firstOrNull { it.id.equals(id, ignoreCase = true) }?.label }
