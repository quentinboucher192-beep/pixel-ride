package fr.pixelride.core.profile

import fr.pixelride.core.TestUtil
import fr.pixelride.core.json.PixelJson
import fr.pixelride.core.model.CompactProfile
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/** Conformité avec `decodeProfile` / `profileAt` de shared/src/profile.ts (fixture générée par le TypeScript). */
class RouteProfileTest {
    private val fixture = TestUtil.json("fixtures/profile.json").jsonObject
    private val compact = PixelJson.decodeFromJsonElement(CompactProfile.serializer(), fixture["compact"]!!)
    private val expected = fixture["expected"]!!.jsonObject
    private val profile = RouteProfile.decode(compact)

    private fun JsonObject.num(key: String) = this[key]!!.jsonPrimitive.double
    private fun JsonObject.nums(key: String) = this[key]!!.jsonArray.map { it.jsonPrimitive.double }

    private fun close(expected: Double, actual: Double, what: String) {
        assertTrue("$what : attendu $expected, obtenu $actual", abs(expected - actual) <= 1e-6 * maxOf(1.0, abs(expected)))
    }

    @Test
    fun `totaux identiques au serveur`() {
        assertEquals(expected["n"]!!.jsonPrimitive.int, profile.size)
        close(expected.num("totalDist"), profile.totalDist, "totalDist")
        close(expected.num("totalGain"), profile.totalGain, "totalGain")
        close(expected.num("totalLoss"), profile.totalLoss, "totalLoss")
        close(expected.num("minEle"), profile.minEle, "minEle")
        close(expected.num("maxEle"), profile.maxEle, "maxEle")
        expected.nums("bbox").forEachIndexed { i, v -> close(v, profile.bbox[i], "bbox[$i]") }
        assertArrayEquals(compact.s.toIntArray(), profile.simple)
    }

    @Test
    fun `colonnes decodees, pentes et cumuls identiques`() {
        val indices = expected["indices"]!!.jsonArray.map { it.jsonPrimitive.int }
        for (key in listOf("dist", "lat", "lon", "ele", "grade", "cumGain", "cumLoss")) {
            val values = expected.nums(key)
            val arr = when (key) {
                "dist" -> profile.dist
                "lat" -> profile.lat
                "lon" -> profile.lon
                "ele" -> profile.ele
                "grade" -> profile.grade
                "cumGain" -> profile.cumGain
                else -> profile.cumLoss
            }
            indices.forEachIndexed { k, i -> close(values[k], arr[i], "$key[$i]") }
        }
    }

    @Test
    fun `interpolation a une distance donnee`() {
        for (probe in (expected["at"] as JsonArray).map { it.jsonObject }) {
            val s = profile.at(probe.num("d"))
            assertEquals(probe["index"]!!.jsonPrimitive.int, s.index)
            close(probe.num("lat"), s.lat, "lat@${probe.num("d")}")
            close(probe.num("lon"), s.lon, "lon@${probe.num("d")}")
            close(probe.num("ele"), s.ele, "ele@${probe.num("d")}")
            close(probe.num("grade"), s.grade, "grade@${probe.num("d")}")
            close(probe.num("cumGain"), s.cumGain, "cumGain@${probe.num("d")}")
        }
    }

    @Test
    fun `D+ restant et colonnes du graphique`() {
        close(profile.totalGain, profile.gainBetween(0.0, profile.totalDist), "D+ total")
        assertEquals(0.0, profile.gainBetween(profile.totalDist, profile.totalDist), 0.0)
        val cols = profile.elevationColumns(120)
        assertEquals(120, cols.size)
        close(profile.maxEle, cols.max(), "sommet conservé")
        assertTrue(cols.all { it >= profile.minEle - 1e-9 })
        val path = profile.simplifiedPath()
        assertEquals(compact.s.size, path.size)
        close(profile.lat[0], path.first().first, "départ")
    }

    @Test
    fun `decodage des deltas et hysteresis`() {
        val d = RouteProfile.deltaDecode(listOf(0, 100, 100, -50), 10.0)
        assertArrayEquals(doubleArrayOf(0.0, 10.0, 20.0, 15.0), d, 1e-12)
        val (gain, loss) = RouteProfile.cumulativeGainLoss(doubleArrayOf(100.0, 101.0, 103.0, 102.5, 99.0, 105.0), 2.0)
        assertArrayEquals(doubleArrayOf(0.0, 0.0, 3.0, 3.0, 3.0, 9.0), gain, 1e-12)
        assertArrayEquals(doubleArrayOf(0.0, 0.0, 0.0, 0.0, 4.0, 4.0), loss, 1e-12)
        assertEquals(9.0, gain.last(), 1e-12)
        assertEquals(4.0, loss.last(), 1e-12)
    }
}
