package fr.pixelride.core.profile

import fr.pixelride.core.model.CompactProfile
import kotlin.math.max
import kotlin.math.min

/**
 * Profil complet d'un parcours, reconstruit à partir du [CompactProfile] reçu du serveur.
 * Portage fidèle de `decodeProfile` (shared/src/profile.ts) : distances, coordonnées et altitudes
 * décodées, pentes et cumuls de dénivelé recalculés de façon déterministe.
 */
class RouteProfile(
    val step: Double,
    val dist: DoubleArray,
    val lat: DoubleArray,
    val lon: DoubleArray,
    val ele: DoubleArray,
    /** Pente en % sur une fenêtre de ±50 m. */
    val grade: DoubleArray,
    /** D+ cumulé depuis le départ (m). */
    val cumGain: DoubleArray,
    /** D- cumulé depuis le départ (m, positif). */
    val cumLoss: DoubleArray,
    /** Indices du tracé simplifié. */
    val simple: IntArray,
) {
    val size: Int get() = dist.size
    val totalDist: Double get() = if (dist.isEmpty()) 0.0 else dist[dist.size - 1]
    val totalGain: Double get() = if (cumGain.isEmpty()) 0.0 else cumGain[cumGain.size - 1]
    val totalLoss: Double get() = if (cumLoss.isEmpty()) 0.0 else cumLoss[cumLoss.size - 1]
    val minEle: Double = ele.minOrNull() ?: 0.0
    val maxEle: Double = ele.maxOrNull() ?: 0.0

    /** Emprise [minLat, minLon, maxLat, maxLon]. */
    val bbox: DoubleArray = doubleArrayOf(
        lat.minOrNull() ?: 0.0,
        lon.minOrNull() ?: 0.0,
        lat.maxOrNull() ?: 0.0,
        lon.maxOrNull() ?: 0.0,
    )

    /** Valeurs interpolées à une distance donnée du départ. */
    data class Sample(
        val index: Int,
        val lat: Double,
        val lon: Double,
        val ele: Double,
        val grade: Double,
        val cumGain: Double,
        val cumLoss: Double,
    )

    fun at(distM: Double): Sample {
        require(size > 0) { "Profil vide" }
        val d = max(0.0, min(totalDist, distM))
        val i = lowerIndex(dist, d)
        val i1 = min(size - 1, i + 1)
        val d0 = dist[i]
        val d1 = dist[i1]
        val f = if (d1 > d0) (d - d0) / (d1 - d0) else 0.0
        fun lerp(arr: DoubleArray) = arr[i] + (arr[i1] - arr[i]) * f
        return Sample(i, lerp(lat), lerp(lon), lerp(ele), lerp(grade), lerp(cumGain), lerp(cumLoss))
    }

    /** D+ entre deux distances (m). */
    fun gainBetween(fromM: Double, toM: Double): Double = max(0.0, at(toM).cumGain - at(fromM).cumGain)

    /** Points (lat, lon) du tracé simplifié, pour l'affichage sur une carte. */
    fun simplifiedPath(): List<Pair<Double, Double>> {
        val indices = if (simple.size >= 2) simple.toList() else dist.indices.toList()
        return indices.filter { it in 0 until size }.map { lat[it] to lon[it] }
    }

    /**
     * Échantillonne l'altitude en [columns] colonnes régulières (pour dessiner le profil) :
     * chaque colonne garde l'altitude maximale de sa tranche, pour ne pas raboter les sommets.
     */
    fun elevationColumns(columns: Int): DoubleArray {
        require(columns > 0)
        val out = DoubleArray(columns)
        if (size == 0) return out
        val total = totalDist
        var j = 0
        for (c in 0 until columns) {
            val from = total * c / columns
            val to = total * (c + 1) / columns
            var best = Double.NEGATIVE_INFINITY
            while (j < size - 1 && dist[j + 1] < from) j++
            var k = j
            while (k < size && dist[k] <= to) {
                if (ele[k] > best) best = ele[k]
                k++
            }
            out[c] = if (best.isFinite()) best else at((from + to) / 2).ele
        }
        return out
    }

    companion object {
        /** Décode un profil compact (`decodeProfile` côté serveur). */
        fun decode(c: CompactProfile, gainThreshold: Double = 2.0): RouteProfile {
            val dist = deltaDecode(c.d, 10.0)
            val lat = deltaDecode(c.la, 1e5)
            val lon = deltaDecode(c.lo, 1e5)
            val ele = deltaDecode(c.e, 10.0)
            require(dist.size == lat.size && dist.size == lon.size && dist.size == ele.size) {
                "Colonnes du profil de longueurs différentes"
            }
            val grade = computeGrades(dist, ele, 50.0)
            val (gain, loss) = cumulativeGainLoss(ele, gainThreshold)
            return RouteProfile(c.step, dist, lat, lon, ele, grade, gain, loss, c.s.toIntArray())
        }

        fun deltaDecode(values: List<Long>, scale: Double): DoubleArray {
            val out = DoubleArray(values.size)
            var acc = 0L
            for (i in values.indices) {
                acc += values[i]
                out[i] = acc / scale
            }
            return out
        }

        /** Pente (%) en chaque point sur une fenêtre de ±halfWindow mètres, bornée à ±35 %. */
        fun computeGrades(dist: DoubleArray, ele: DoubleArray, halfWindow: Double): DoubleArray {
            val n = dist.size
            val out = DoubleArray(n)
            var a = 0
            var b = 0
            for (i in 0 until n) {
                while (a < i && dist[i] - dist[a] > halfWindow) a++
                if (b < i) b = i
                while (b < n - 1 && dist[b + 1] - dist[i] <= halfWindow) b++
                val dd = dist[b] - dist[a]
                val g = if (dd > 1) ((ele[b] - ele[a]) / dd) * 100 else 0.0
                out[i] = max(-35.0, min(35.0, g))
            }
            return out
        }

        /** Cumul de D+ / D- avec hystérésis (seuil en mètres). */
        fun cumulativeGainLoss(ele: DoubleArray, threshold: Double): Pair<DoubleArray, DoubleArray> {
            val n = ele.size
            val gain = DoubleArray(n)
            val loss = DoubleArray(n)
            if (n == 0) return gain to loss
            var ref = ele[0]
            var g = 0.0
            var l = 0.0
            for (i in 1 until n) {
                val e = ele[i]
                if (e - ref >= threshold) {
                    g += e - ref
                    ref = e
                } else if (ref - e >= threshold) {
                    l += ref - e
                    ref = e
                }
                gain[i] = g
                loss[i] = l
            }
            return gain to loss
        }

        /** Plus grand indice i tel que arr[i] <= x (0 si x est avant le début). */
        fun lowerIndex(arr: DoubleArray, x: Double): Int {
            if (arr.isEmpty() || x <= arr[0]) return 0
            var lo = 0
            var hi = arr.size - 1
            if (x >= arr[hi]) return hi
            while (hi - lo > 1) {
                val mid = (lo + hi) ushr 1
                if (arr[mid] <= x) lo = mid else hi = mid
            }
            return lo
        }
    }
}
