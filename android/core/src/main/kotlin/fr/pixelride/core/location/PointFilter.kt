package fr.pixelride.core.location

import fr.pixelride.core.format.Fmt
import fr.pixelride.core.geo.Geo
import fr.pixelride.core.model.TrackPoint

/** Position brute fournie par le GPS (indépendante d'Android). */
data class RawFix(
    /** Heure de la position (ms, UTC). */
    val t: Long,
    val lat: Double,
    val lon: Double,
    /** Précision horizontale (m), null si inconnue. */
    val accuracyM: Double?,
    val altitudeM: Double? = null,
    val speedMps: Double? = null,
    val bearingDeg: Double? = null,
    val batteryPct: Int? = null,
)

enum class RejectReason { INACCURATE, NO_ACCURACY, INVALID, NOT_NEWER, TOO_FAST }

sealed interface FilterResult {
    data class Accepted(val point: TrackPoint) : FilterResult
    data class Rejected(val reason: RejectReason) : FilterResult
}

/**
 * Filtre des positions avant mise en tampon :
 * - précision inconnue ou supérieure à [maxAccuracyM] (30 m) → écartée ;
 * - coordonnées invalides → écartée ;
 * - heure non strictement croissante → écartée (le serveur l'ignorerait) ;
 * - saut impossible (> 120 km/h depuis le point précédent, ou vitesse GPS > 120 km/h) → écartée.
 * Les valeurs sont arrondies pour alléger les envois (1e-6 degré ≈ 0,1 m).
 */
class PointFilter(
    private val maxAccuracyM: Double = 30.0,
    private val maxSpeedMps: Double = 120.0 / 3.6,
) {
    private var last: TrackPoint? = null

    /** Heure du dernier point accepté (ms). */
    val lastTime: Long? get() = last?.t

    var acceptedCount: Long = 0
        private set
    var rejectedCount: Long = 0
        private set

    /** Reprend après un redémarrage : les points d'heure <= [t] seront écartés. */
    fun resumeAfter(t: Long?, lat: Double? = null, lon: Double? = null) {
        last = if (t != null) TrackPoint(t = t, lat = lat ?: Double.NaN, lon = lon ?: Double.NaN) else null
    }

    fun offer(fix: RawFix): FilterResult {
        val reason = check(fix)
        if (reason != null) {
            rejectedCount++
            return FilterResult.Rejected(reason)
        }
        val point = TrackPoint(
            t = fix.t,
            lat = Fmt.round(fix.lat, 6),
            lon = Fmt.round(fix.lon, 6),
            ele = fix.altitudeM?.takeIf { it.isFinite() }?.let { Fmt.round(it, 1) },
            spd = fix.speedMps?.takeIf { it.isFinite() && it >= 0 }?.let { Fmt.round(it, 2) },
            acc = fix.accuracyM?.let { Fmt.round(it, 1) },
            brg = fix.bearingDeg?.takeIf { it.isFinite() }?.let { Fmt.round(((it % 360) + 360) % 360, 1) },
            bat = fix.batteryPct?.coerceIn(0, 100),
        )
        last = point
        acceptedCount++
        return FilterResult.Accepted(point)
    }

    private fun check(fix: RawFix): RejectReason? {
        val acc = fix.accuracyM ?: return RejectReason.NO_ACCURACY
        if (!acc.isFinite() || acc > maxAccuracyM) return RejectReason.INACCURATE
        if (!Geo.isValidLatLon(fix.lat, fix.lon)) return RejectReason.INVALID
        val prev = last
        if (prev != null && fix.t <= prev.t) return RejectReason.NOT_NEWER
        if (fix.speedMps != null && fix.speedMps.isFinite() && fix.speedMps > maxSpeedMps) return RejectReason.TOO_FAST
        if (prev != null && prev.lat.isFinite() && prev.lon.isFinite()) {
            val dt = (fix.t - prev.t) / 1000.0
            val d = Geo.haversine(prev.lat, prev.lon, fix.lat, fix.lon)
            // Tolérance : la précision peut expliquer un petit saut sur un intervalle court.
            if (dt > 0 && (d - acc) / dt > maxSpeedMps) return RejectReason.TOO_FAST
        }
        return null
    }
}
