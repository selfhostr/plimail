package io.selfhostr.plimail.core.network

/**
 * Where something notifies (specs/api/accounts.md, chat.md): `all`, `computer` (the browsers), `phone` (the native
 * apps) or `none`. The phone's choice and the computer's are two halves of one value: changing one half must start
 * from the value the server holds now, or it erases the other.
 */
object NotificationPlaces {
    const val ALL = "all"
    const val COMPUTER = "computer"
    const val PHONE = "phone"
    const val NONE = "none"

    val CHOICES = listOf(ALL, COMPUTER, PHONE, NONE)

    /** [value] when it is one of the four choices, else null (a newer server may say more: never guess). */
    fun known(value: String?): String? = value?.takeIf { it in CHOICES }

    fun computer(choice: String): Boolean = choice == ALL || choice == COMPUTER

    fun phone(choice: String): Boolean = choice == ALL || choice == PHONE

    fun of(computer: Boolean, phone: Boolean): String = when {
        computer && phone -> ALL
        computer -> COMPUTER
        phone -> PHONE
        else -> NONE
    }

    /** [current] with the phone's half set to [on]; the computer's half stays what [current] says. */
    fun withPhone(current: String, on: Boolean): String = of(computer(current), on)

    /** [current] with the computer's half set to [on]; the phone's half stays what [current] says. */
    fun withComputer(current: String, on: Boolean): String = of(on, phone(current))

    /** An account of an older server knows muted or not only. */
    fun ofAccount(notifications: String?, muted: Boolean): String = known(notifications) ?: if (muted) NONE else ALL
}
