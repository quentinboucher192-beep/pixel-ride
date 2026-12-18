package fr.pixelride.core.upload

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.random.Random

class BackoffTest {
    @Test
    fun `croissance exponentielle plafonnee`() {
        val b = Backoff(initialMs = 2_000, maxMs = 60_000, jitter = 0.0)
        assertEquals(listOf(2_000L, 4_000L, 8_000L, 16_000L, 32_000L, 60_000L, 60_000L), (1..7).map { b.delayMs(it) })
        assertEquals(60_000L, b.delayMs(500))
        assertEquals(2_000L, b.delayMs(0))
    }

    @Test
    fun `gigue bornee`() {
        val b = Backoff(initialMs = 1_000, maxMs = 60_000, jitter = 0.2, random = Random(42))
        repeat(200) {
            val d = b.delayMs(4)
            assertTrue("$d", d in 6_400L..9_600L)
        }
        repeat(200) { assertTrue(b.delayMs(20) <= 60_000L) }
    }
}
