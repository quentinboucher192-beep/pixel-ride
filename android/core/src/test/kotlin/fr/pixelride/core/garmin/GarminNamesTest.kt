package fr.pixelride.core.garmin

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GarminNamesTest {
    @Test
    fun `montres et compteurs Garmin reconnus, accents compris`() {
        listOf("Forerunner 255", "fēnix 7", "Fenix7", "vívoactive 5", "Venu 3S", "Instinct 2X Solar", "Edge 540", "epix Pro", "Garmin Swim 2", "MARQ Athlete")
            .forEach { assertTrue(it, GarminNames.isGarminWatch(it)) }
    }

    @Test
    fun `autres appareils ecartes`() {
        listOf(null, "", "Galaxy Watch6", "Pixel Buds", "Garmin Index S2", "HRM-Pro", "Varia RTL515", "Edgeworth", "Microsoft Edge")
            .forEach { assertFalse(it.toString(), GarminNames.isGarminWatch(it)) }
    }
}
