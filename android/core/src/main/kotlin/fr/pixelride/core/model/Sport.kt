package fr.pixelride.core.model

/**
 * Sport d'un parcours, choisi dans l'éditeur du site (mêmes valeurs que shared/src/sport.ts) : il règle
 * l'affichage (vitesse ou allure), les vitesses de simulation proposées et le type d'activité Strava.
 */
enum class Sport(
    val key: String,
    val label: String,
    /** Nom de la personne virtuelle d'une simulation. */
    val virtualName: String,
    /** À pied : allure en min/km plutôt que la vitesse. */
    val pace: Boolean,
    /** Vitesses sur le plat proposées pour une simulation (km/h), dans les bornes du serveur. */
    val simSpeeds: List<Double>,
    val simFlatKmh: Double,
    /** Strava a un type d'activité virtuelle pour ce sport (pas de randonnée virtuelle). */
    val stravaSim: Boolean,
) {
    BIKE("bike", "VÉLO", "cycliste virtuel", false, listOf(15.0, 20.0, 25.0, 30.0, 35.0, 40.0), 25.0, true),
    TRAIL("trail", "TRAIL", "traileur virtuel", true, listOf(6.0, 8.0, 10.0, 12.0, 14.0, 16.0), 10.0, true),
    HIKE("hike", "RANDO", "randonneur virtuel", true, listOf(3.0, 4.0, 4.8, 5.5, 6.5), 4.8, false),
    ;

    companion object {
        /** Sport reçu du serveur ; vélo pour une valeur absente ou inconnue (anciens parcours). */
        fun of(key: String?): Sport = entries.firstOrNull { it.key == key } ?: BIKE
    }
}
