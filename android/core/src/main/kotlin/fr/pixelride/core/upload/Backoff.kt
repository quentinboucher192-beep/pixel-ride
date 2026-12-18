package fr.pixelride.core.upload

import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.random.Random

/**
 * Attente croissante entre deux essais : initial × facteur^(essai−1), plafonnée, avec une gigue
 * de ±[jitter] pour éviter que plusieurs clients ne réessaient en même temps.
 */
class Backoff(
    val initialMs: Long = 2_000,
    val maxMs: Long = 60_000,
    val factor: Double = 2.0,
    val jitter: Double = 0.2,
    private val random: Random = Random.Default,
) {
    init {
        require(initialMs > 0 && maxMs >= initialMs && factor >= 1.0 && jitter in 0.0..1.0)
    }

    /** Délai avant l'essai numéro [attempt] (1 = premier nouvel essai). */
    fun delayMs(attempt: Int): Long {
        val n = max(1, attempt)
        val raw = initialMs * factor.pow(min(n - 1, 30).toDouble())
        val capped = min(maxMs.toDouble(), raw)
        val spread = if (jitter > 0) 1.0 + (random.nextDouble() * 2 - 1) * jitter else 1.0
        return max(initialMs / 2, min(maxMs, (capped * spread).toLong()))
    }
}
