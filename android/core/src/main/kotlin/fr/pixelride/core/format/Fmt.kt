package fr.pixelride.core.format

import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToLong

/**
 * Formats français, identiques à shared/src/format.ts : « 12,4 km/h », « 1 234 m », « 14 h 05 ».
 * Les séparateurs sont des espaces insécables classiques (U+00A0), bien couvertes par les polices pixel.
 * Implémentation indépendante de la locale de l'appareil (résultats identiques partout).
 */
object Fmt {
    const val NBSP = '\u00a0'
    private const val NBSP_S = "\u00a0"

    /** Arrondi « JavaScript » (Math.round : demi vers +∞). */
    private fun jsRound(v: Double): Long = floor(v + 0.5).toLong()

    private fun groupDigits(digits: String): String {
        val sb = StringBuilder()
        val n = digits.length
        for (i in 0 until n) {
            if (i > 0 && (n - i) % 3 == 0) sb.append(NBSP)
            sb.append(digits[i])
        }
        return sb.toString()
    }

    /** « 1 234 ». */
    fun int(v: Double): String {
        if (!v.isFinite()) return "—"
        val r = jsRound(v)
        val s = groupDigits(abs(r).toString())
        // Comme Intl.NumberFormat : un négatif arrondi à zéro garde son signe (« -0 »).
        return if (r < 0 || (r == 0L && v < 0)) "-$s" else s
    }

    fun int(v: Long): String = int(v.toDouble())

    /** « 12,4 » (une décimale, arrondi au plus proche, demi en s'éloignant de zéro). */
    fun dec1(v: Double): String {
        if (!v.isFinite()) return "—"
        val bd = BigDecimal(v.toString()).setScale(1, RoundingMode.HALF_UP)
        val negative = bd.signum() < 0 || (bd.signum() == 0 && v < 0)
        val plain = bd.abs().toPlainString()
        val intPart = plain.substringBefore('.')
        val frac = plain.substringAfter('.', "0")
        val s = groupDigits(intPart) + "," + frac
        return if (negative) "-$s" else s
    }

    /** « 12,4 » (km/h). */
    fun speed(kmh: Double): String = dec1(max(0.0, kmh))

    /** « 12,4 km/h ». */
    fun speedUnit(kmh: Double): String = "${speed(kmh)}${NBSP_S}km/h"

    /** Allure « 6'12 » (min/km) ; « –'– » à l'arrêt ou presque (comme fmtPace du site). */
    fun pace(kmh: Double): String {
        if (!(kmh > 0.6)) return "–'–"
        val s = jsRound(3600 / kmh)
        return "${s / 60}'${(s % 60).toString().padStart(2, '0')}"
    }

    /** « 6'12 /km » à pied, « 12,4 km/h » à vélo. */
    fun paceOrSpeed(kmh: Double, pace: Boolean): String = if (pace) "${pace(kmh)}${NBSP_S}/km" else speedUnit(kmh)

    /** « 12,4 km » ou « 850 m ». */
    fun distance(m: Double): String =
        if (abs(m) < 1000) "${int(m)}${NBSP_S}m" else "${dec1(m / 1000)}${NBSP_S}km"

    /** Toujours en km : « 0,8 km ». */
    fun km(m: Double): String = "${dec1(m / 1000)}${NBSP_S}km"

    /** « 1 234 m ». */
    fun meters(m: Double): String = "${int(m)}${NBSP_S}m"

    /** « +6,8 % », « −3,2 % » (signe moins typographique), « 0,0 % ». */
    fun grade(pct: Double): String {
        if (!pct.isFinite()) return "—"
        val v = jsRound(pct * 10) / 10.0
        val sign = when {
            v > 0 -> "+"
            v < 0 -> "\u2212"
            else -> ""
        }
        return "$sign${dec1(abs(v))}${NBSP_S}%"
    }

    /** « 12 °C ». */
    fun temp(c: Double): String = "${int(c)}${NBSP_S}°C"

    /** Durée : « 45 s », « 12 min », « 1 h 05 ». */
    fun duration(totalS: Double): String {
        val s = max(0L, jsRound(totalS))
        if (s < 60) return "$s${NBSP_S}s"
        val h = s / 3600
        val m = (s % 3600) / 60
        if (h == 0L) return "$m${NBSP_S}min"
        return "$h${NBSP_S}h${NBSP_S}${m.toString().padStart(2, '0')}"
    }

    /** Chrono : « 1:05:09 » ou « 05:09 ». */
    fun chrono(totalS: Double): String {
        val s = max(0L, floor(totalS).toLong())
        val h = s / 3600
        val m = (s % 3600) / 60
        val sec = s % 60
        val mm = m.toString().padStart(2, '0')
        val ss = sec.toString().padStart(2, '0')
        return if (h > 0) "$h:$mm:$ss" else "$mm:$ss"
    }

    /** Heure : « 14 h 05 ». */
    fun clock(ms: Long, zone: ZoneId = ZoneId.systemDefault()): String {
        val t = Instant.ofEpochMilli(ms).atZone(zone)
        return "${t.hour.toString().padStart(2, '0')}${NBSP_S}h${NBSP_S}${t.minute.toString().padStart(2, '0')}"
    }

    private val DATE_FORMAT: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE d MMM yyyy", Locale.FRANCE)

    /** « sam. 18 déc. 2026 ». */
    fun date(ms: Long, zone: ZoneId = ZoneId.systemDefault()): String =
        DATE_FORMAT.format(Instant.ofEpochMilli(ms).atZone(zone)).replace('\u202f', NBSP)

    /** « il y a 8 s », « il y a 3 min », « à l'instant ». */
    fun ago(seconds: Double): String {
        val s = max(0L, jsRound(seconds))
        return when {
            s < 5 -> "à l'instant"
            s < 60 -> "il y a $s${NBSP_S}s"
            s < 3600 -> "il y a ${s / 60}${NBSP_S}min"
            else -> "il y a ${duration(s.toDouble())}"
        }
    }

    /** « 76 % ». */
    fun percent(v: Double): String = "${int(v)}${NBSP_S}%"

    /** Arrondi à n décimales (pour alléger les points envoyés). */
    fun round(v: Double, decimals: Int): Double {
        var f = 1.0
        repeat(decimals) { f *= 10 }
        return (v * f).roundToLong() / f
    }
}
