package io.selfhostr.plimail.feature.tasks

object Fixtures {
    fun task(id: String, list: String, title: String, due: String?, etag: String, done: Boolean = false, parent: String? = null, uid: String = "uid-$id", notes: String? = null) =
        """{"id":"$id","listId":"$list","etag":"$etag","uid":"$uid","summary":"$title","description":${notes?.let { "\"$it\"" } ?: "null"},""" +
            """"start":null,"due":${due?.let { """{"value":"$it","dateOnly":true,"tzid":null}""" } ?: "null"},""" +
            """"status":"${if (done) "COMPLETED" else "NEEDS-ACTION"}","completed":null,"advanced":false,"priority":null,"categories":[],""" +
            """"parentUid":${parent?.let { "\"$it\"" } ?: "null"},"rrule":null,"messageId":null,"reminderMinutes":null,"sortOrder":null}"""

    const val LISTS = """{"lists":[""" +
        """{"id":"work","accountId":"a","accountName":"Travail","name":"Travail","color":"#3366cc","readOnly":false},""" +
        """{"id":"home","accountId":"a","accountName":"Travail","name":"Maison","color":null,"readOnly":true}],"errors":[]}"""

    /** t2 is due before t1, and t4 is its subtask. */
    val WORK = """{"tasks":[${task("t1", "work", "Rapport", "2027-03-12", "e1", notes = "Notes")},${task("t2", "work", "Appeler", "2027-03-11", "e2", uid = "u2")},""" +
        """${task("t4", "work", "Numéro", null, "e4", parent = "u2")}],"invalid":0}"""

    /** A read-only list with one done task. */
    val HOME = """{"tasks":[${task("t3", "home", "Dossier", null, "e3", done = true)}],"invalid":0}"""
}
