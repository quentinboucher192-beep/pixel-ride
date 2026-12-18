package fr.pixelride.core.location

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PointFilterTest {
    private fun fix(t: Long, lat: Double = 45.0, lon: Double = 5.0, acc: Double? = 5.0, spd: Double? = 6.0) =
        RawFix(t, lat, lon, acc, altitudeM = 412.345, speedMps = spd, bearingDeg = -10.0, batteryPct = 76)

    @Test
    fun `precision superieure a 30 m ecartee`() {
        val f = PointFilter()
        assertEquals(FilterResult.Rejected(RejectReason.INACCURATE), f.offer(fix(1000, acc = 31.0)))
        assertEquals(FilterResult.Rejected(RejectReason.NO_ACCURACY), f.offer(fix(1000, acc = null)))
        val ok = f.offer(fix(1000, acc = 30.0)) as FilterResult.Accepted
        assertEquals(30.0, ok.point.acc!!, 0.0)
        assertEquals(1, f.acceptedCount)
        assertEquals(2, f.rejectedCount)
    }

    @Test
    fun `heures strictement croissantes et coordonnees valides`() {
        val f = PointFilter()
        f.offer(fix(2000))
        assertEquals(FilterResult.Rejected(RejectReason.NOT_NEWER), f.offer(fix(2000, lat = 45.00001)))
        assertEquals(FilterResult.Rejected(RejectReason.NOT_NEWER), f.offer(fix(1500)))
        assertEquals(FilterResult.Rejected(RejectReason.INVALID), f.offer(fix(3000, lat = 95.0)))
        assertEquals(FilterResult.Rejected(RejectReason.INVALID), f.offer(fix(3000, lat = 0.0, lon = 0.0)))
    }

    @Test
    fun `sauts impossibles ecartes`() {
        val f = PointFilter()
        f.offer(fix(1000))
        // ~1,1 km en 1 s
        assertEquals(FilterResult.Rejected(RejectReason.TOO_FAST), f.offer(fix(2000, lat = 45.01)))
        assertEquals(FilterResult.Rejected(RejectReason.TOO_FAST), f.offer(fix(2000, spd = 40.0)))
        // 10 m en 1 s : normal
        assertEquals(true, f.offer(fix(3000, lat = 45.00009)) is FilterResult.Accepted)
    }

    @Test
    fun `valeurs arrondies et cap normalise`() {
        val p = (PointFilter().offer(RawFix(1000, 45.1234567891, 5.9876543219, 4.26, 412.345, 6.789, -10.0, 150)) as FilterResult.Accepted).point
        assertEquals(45.123457, p.lat, 0.0)
        assertEquals(5.987654, p.lon, 0.0)
        assertEquals(412.3, p.ele!!, 0.0)
        assertEquals(6.79, p.spd!!, 0.0)
        assertEquals(4.3, p.acc!!, 0.0)
        assertEquals(350.0, p.brg!!, 0.0)
        assertEquals(100, p.bat)
        val noSpeed = (PointFilter().offer(RawFix(1000, 45.0, 5.0, 4.0, null, null, null, null)) as FilterResult.Accepted).point
        assertNull(noSpeed.spd)
        assertNull(noSpeed.ele)
    }

    @Test
    fun `reprise apres redemarrage`() {
        val f = PointFilter()
        f.resumeAfter(5000)
        assertEquals(FilterResult.Rejected(RejectReason.NOT_NEWER), f.offer(fix(4000)))
        assertEquals(true, f.offer(fix(6000)) is FilterResult.Accepted)
    }
}
