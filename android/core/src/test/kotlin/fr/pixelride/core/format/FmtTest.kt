package fr.pixelride.core.format

import fr.pixelride.core.TestUtil
import kotlinx.serialization.json.double
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.long
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.ZoneId

/** Conformité avec shared/src/format.ts (fixture générée par le TypeScript). */
class FmtTest {
    private val fixture = TestUtil.json("fixtures/format.json").jsonObject

    private fun check(name: String, f: (Double) -> String) {
        for (pair in fixture[name]!!.jsonArray) {
            val input = pair.jsonArray[0].jsonPrimitive.double
            val expected = pair.jsonArray[1].jsonPrimitive.content
            assertEquals("$name($input)", expected, f(input))
        }
    }

    @Test fun entiers() = check("int") { Fmt.int(it) }
    @Test fun decimales() = check("dec1") { Fmt.dec1(it) }
    @Test fun vitesses() = check("speed") { Fmt.speed(it) }
    @Test fun allures() = check("pace") { Fmt.pace(it) }
    @Test fun distances() = check("distance") { Fmt.distance(it) }
    @Test fun kilometres() = check("km") { Fmt.km(it) }
    @Test fun metres() = check("meters") { Fmt.meters(it) }
    @Test fun pentes() = check("grade") { Fmt.grade(it) }
    @Test fun temperatures() = check("temp") { Fmt.temp(it) }
    @Test fun durees() = check("duration") { Fmt.duration(it) }
    @Test fun chronos() = check("chrono") { Fmt.chrono(it) }
    @Test fun ilya() = check("ago") { Fmt.ago(it) }

    @Test
    fun heures() {
        for (pair in fixture["clock"]!!.jsonArray) {
            val ms = pair.jsonArray[0].jsonPrimitive.long
            assertEquals(pair.jsonArray[1].jsonPrimitive.content, Fmt.clock(ms, ZoneId.of("Europe/Paris")))
        }
    }

    @Test
    fun `exemples du cahier des charges`() {
        assertEquals("12,4\u00a0km/h", Fmt.speedUnit(12.4))
        assertEquals("1\u00a0234\u00a0m", Fmt.meters(1234.0))
        val paris = ZoneId.of("Europe/Paris")
        val t = java.time.ZonedDateTime.of(2026, 6, 1, 14, 5, 0, 0, paris).toInstant().toEpochMilli()
        assertEquals("14\u00a0h\u00a005", Fmt.clock(t, paris))
        assertEquals("76\u00a0%", Fmt.percent(76.0))
        assertEquals("ven. 18 déc. 2026", Fmt.date(java.time.ZonedDateTime.of(2026, 12, 18, 10, 0, 0, 0, paris).toInstant().toEpochMilli(), paris))
        assertEquals("★★★☆☆", Labels.stars(3))
        assertEquals("Point de vue", Labels.checkpointKind("point_de_vue"))
    }
}
