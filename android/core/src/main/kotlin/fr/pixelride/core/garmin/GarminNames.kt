package fr.pixelride.core.garmin

/**
 * Reconnaît une montre ou un compteur Garmin d'après le nom Bluetooth qu'il annonce
 * (« Forerunner 255 », « fēnix 7 », « Edge 540 »…). Les balances, capteurs et casques Garmin
 * (Index, HRM, Varia…) ne reçoivent pas les notifications : ils sont écartés.
 */
object GarminNames {
    private val families = listOf(
        "forerunner", "fenix", "epix", "enduro", "instinct", "venu", "vivoactive", "vivomove", "vivosmart",
        "vivofit", "lily", "approach", "descent", "marq", "quatix", "tactix", "bounce", "edge", "d2",
    )
    private val excluded = listOf("index", "hrm", "varia", "rally", "vector", "tempe", "inreach", "dash cam")

    /** Supprime les accents (« fēnix », « vívoactive ») et met en minuscules. */
    private fun normalize(name: String): String =
        java.text.Normalizer.normalize(name, java.text.Normalizer.Form.NFD)
            .replace(Regex("\\p{Mn}+"), "")
            .lowercase()

    fun isGarminWatch(name: String?): Boolean {
        if (name.isNullOrBlank()) return false
        val n = normalize(name)
        if (excluded.any { n.contains(it) }) return false
        val words = n.split(Regex("[^a-z0-9]+")).filter { it.isNotEmpty() }
        // Le nom commence par la gamme (« Edge 540 », « Fenix7 ») ; « Garmin » peut être n'importe où.
        val first = words.firstOrNull() ?: return false
        return "garmin" in words || families.any { f -> first == f || (first.startsWith(f) && first.drop(f.length).all(Char::isDigit)) }
    }
}
