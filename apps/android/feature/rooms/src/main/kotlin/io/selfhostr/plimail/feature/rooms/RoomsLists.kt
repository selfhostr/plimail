package io.selfhostr.plimail.feature.rooms

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The voice rooms as the list shows them: the user's own order (`chatOrder.rooms`), what they hid apart (chat.md, Mute and hide). */
object RoomsLists {
    /** `rooms` of the stored `chatOrder`: ids only, doubles and empty ones left out. */
    fun orderOf(chatOrder: JsonElement?): List<String> =
        ((chatOrder as? JsonObject)?.get("rooms") as? JsonArray).orEmpty()
            .mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.takeIf { s -> s.isNotEmpty() } }.distinct()

    /** [rooms] with the listed ones first, as listed, then the others in the server's order. */
    fun ordered(rooms: List<ChatRoom>, order: List<String>): List<ChatRoom> {
        if (order.isEmpty()) return rooms
        val rank = order.withIndex().associate { (i, id) -> id to i }
        val (listed, others) = rooms.partition { it.id in rank }
        return listed.sortedBy { rank.getValue(it.id) } + others
    }

    fun shown(rooms: List<ChatRoom>, order: List<String>): List<ChatRoom> = ordered(rooms, order).filterNot { it.hidden }

    fun hidden(rooms: List<ChatRoom>, order: List<String>): List<ChatRoom> = ordered(rooms, order).filter { it.hidden }
}

/** The entries of a room row's one long-press menu, in sections: the manage actions when allowed, then « Masquer ». */
object RoomMenu {
    enum class Item { Edit, Delete, Hide }

    fun sectionsOf(canManage: Boolean): List<List<Item>> =
        (if (canManage) listOf(listOf(Item.Edit), listOf(Item.Delete)) else emptyList()) + listOf(listOf(Item.Hide))
}
