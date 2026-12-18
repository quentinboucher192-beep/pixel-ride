package fr.pixelride.core.format

/** Libellés français des types de checkpoints et de segments. */
object Labels {
    fun checkpointKind(kind: String): String = when (kind) {
        "ravito" -> "Ravito"
        "sommet" -> "Sommet"
        "ville" -> "Ville"
        "point_de_vue" -> "Point de vue"
        "danger" -> "Danger"
        else -> "Repère"
    }

    /** Petit symbole affiché devant un checkpoint. */
    fun checkpointSymbol(kind: String): String = when (kind) {
        "ravito" -> "R"
        "sommet" -> "▲"
        "ville" -> "V"
        "point_de_vue" -> "◉"
        "danger" -> "!"
        else -> "•"
    }

    fun segmentKind(kind: String): String = when (kind) {
        "montee" -> "Montée"
        "grosse_montee" -> "Grosse montée"
        "raidard" -> "Raidard"
        "descente" -> "Descente"
        "plat" -> "Plat"
        "boss" -> "BOSS"
        else -> "Segment"
    }

    fun sessionStatus(status: String): String = when (status) {
        "live" -> "En cours"
        "paused" -> "En pause"
        "finished" -> "Terminée"
        "aborted" -> "Interrompue"
        else -> status
    }

    /** « ★★★☆☆ ». */
    fun stars(n: Int): String {
        val k = n.coerceIn(0, 5)
        return "★".repeat(k) + "☆".repeat(5 - k)
    }
}
