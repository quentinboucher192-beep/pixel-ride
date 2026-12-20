package fr.pixelride.core.format

import java.time.LocalDate
import java.time.LocalTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class ParisTimeTest {
    private val nb = '\u00a0'

    @Test
    fun `heure de Paris en hiver et en ete`() {
        // 9 h à Paris = 8 h UTC en hiver, 7 h UTC en été.
        assertEquals(1798272000000L, ParisTime.at(LocalDate.of(2026, 12, 26), LocalTime.of(9, 0)))
        assertEquals(1782630000000L, ParisTime.at(LocalDate.of(2026, 6, 28), LocalTime.of(9, 0)))
        assertEquals(LocalDate.of(2026, 12, 26), ParisTime.date(1798272000000L))
        // 23 h 30 UTC le 25 = 0 h 30 le 26 à Paris.
        assertEquals(LocalDate.of(2026, 12, 27), ParisTime.tomorrow(1798241400000L))
    }

    @Test
    fun `textes comme sur le site`() {
        val now = ParisTime.at(LocalDate.of(2026, 12, 24), LocalTime.of(20, 0))
        val sat = ParisTime.at(LocalDate.of(2026, 12, 26), LocalTime.of(9, 5))
        assertEquals("samedi 26 décembre à 09${nb}h${nb}05", ParisTime.whenText(sat, now))
        assertEquals("demain à 09${nb}h${nb}00", ParisTime.whenText(ParisTime.at(LocalDate.of(2026, 12, 25), LocalTime.of(9, 0)), now))
        assertEquals("aujourd'hui à 22${nb}h${nb}00", ParisTime.whenText(now + 7_200_000, now))
        assertEquals("dans 1${nb}j${nb}13${nb}h", ParisTime.countdown(sat, now))
        assertEquals("dans 3${nb}h${nb}10", ParisTime.countdown(now + 190 * 60_000L, now))
        assertEquals("dans 12${nb}min", ParisTime.countdown(now + 11 * 60_000L + 1, now))
        assertEquals("maintenant", ParisTime.countdown(now - 1, now))
    }

    @Test
    fun `heures refusees par le serveur`() {
        val now = 1_800_000_000_000L
        assertNotNull(ParisTime.check(now + 60_000, now))
        assertNull(ParisTime.check(now + 5 * 60_000, now))
        assertNull(ParisTime.check(now + 60 * 86_400_000L, now))
        assertNotNull(ParisTime.check(now + 61 * 86_400_000L, now))
    }
}
