package fr.pixelride.core.geo

import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

object Geo {
    const val EARTH_RADIUS_M = 6371008.8
    private const val RAD = Math.PI / 180

    /** Distance orthodromique (m), identique à `haversine` de shared/src/geo.ts. */
    fun haversine(aLat: Double, aLon: Double, bLat: Double, bLon: Double): Double {
        val dLat = (bLat - aLat) * RAD
        val dLon = (bLon - aLon) * RAD
        val s1 = sin(dLat / 2)
        val s2 = sin(dLon / 2)
        val s = s1 * s1 + cos(aLat * RAD) * cos(bLat * RAD) * s2 * s2
        return 2 * EARTH_RADIUS_M * asin(min(1.0, sqrt(s)))
    }

    fun isValidLatLon(lat: Double, lon: Double): Boolean =
        lat.isFinite() && lon.isFinite() && lat in -90.0..90.0 && lon in -180.0..180.0 && !(lat == 0.0 && lon == 0.0)
}
