package io.selfhostr.plimail.feature.rooms

/** How the people with a camera on are laid out above the others. */
internal enum class CameraArrangement {
    /** Nobody films. */
    None,

    /** One picture, full width. */
    Single,

    /** Two pictures, one under the other (a phone held upright). */
    Stacked,

    /** Two pictures side by side (a phone held across, or a wide window). */
    SideBySide,

    /** Three or more: a scrolling grid of two columns. */
    Grid,

    /** A screen is shared and keeps the main place: the cameras go in one small horizontal strip. */
    Strip,
}

/** The shape of a tile: width over height. 16:9, and no taller than 3:4 for a portrait picture. */
internal const val WIDEST = 16f / 9f
internal const val TALLEST = 3f / 4f

/** The arrangement for [cameras] pictures. [sharing]: a screen is shared; [landscape]: wider than tall. */
internal fun cameraArrangement(cameras: Int, sharing: Boolean, landscape: Boolean): CameraArrangement = when {
    cameras <= 0 -> CameraArrangement.None
    sharing -> CameraArrangement.Strip
    cameras == 1 -> CameraArrangement.Single
    cameras == 2 -> if (landscape) CameraArrangement.SideBySide else CameraArrangement.Stacked
    else -> CameraArrangement.Grid
}

/** The ratio a lone picture is shown at: its own, kept between portrait 3:4 and landscape 16:9. */
internal fun singleRatio(ratio: Float): Float = if (ratio.isNaN() || ratio <= 0f) WIDEST else ratio.coerceIn(TALLEST, WIDEST)

/** The ratio of a tile in the other arrangements. */
internal fun tileRatio(arrangement: CameraArrangement, ratio: Float): Float = when (arrangement) {
    CameraArrangement.Single -> singleRatio(ratio)
    CameraArrangement.Strip -> WIDEST
    else -> WIDEST
}

/** Who films, in the order of the room. */
internal fun filming(people: List<RoomPerson>): List<RoomPerson> = people.filter { it.camera }

/** Who stays in the list of tiles with an avatar: everyone with no camera on, and no one at all in the strip's case. */
internal fun listed(people: List<RoomPerson>): List<RoomPerson> = people.filter { !it.camera }
