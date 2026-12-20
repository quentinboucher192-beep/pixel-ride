package fr.pixelride.core.format

import fr.pixelride.core.model.AnnounceLimits
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.ceil

/**
 * Heures des sorties annoncées, toujours en heure française (comme le site : shared/src/format.ts),
 * quel que soit le fuseau du téléphone.
 */
object ParisTime {
    val ZONE: ZoneId = ZoneId.of("Europe/Paris")
    private const val NBSP = "\u00a0"
    private val DAY_FORMAT: DateTimeFormatter = DateTimeFormatter.ofPattern("EEEE d MMMM", Locale.FRANCE)

    /** Instant (ms) d'une date et d'une heure de Paris (heure d'été comprise). */
    fun at(date: LocalDate, time: LocalTime): Long = ZonedDateTime.of(date, time, ZONE).toInstant().toEpochMilli()

    fun date(ms: Long): LocalDate = Instant.ofEpochMilli(ms).atZone(ZONE).toLocalDate()

    /** Lendemain (à Paris) : jour proposé par défaut. */
    fun tomorrow(now: Long): LocalDate = date(now).plusDays(1)

    /** « aujourd'hui à 09 h 05 », « demain à 09 h 05 », « samedi 21 décembre à 09 h 05 ». */
    fun whenText(ms: Long, now: Long): String {
        val days = date(ms).toEpochDay() - date(now).toEpochDay()
        val day = when (days) {
            0L -> "aujourd'hui"
            1L -> "demain"
            else -> DAY_FORMAT.format(Instant.ofEpochMilli(ms).atZone(ZONE)).replace('\u202f', '\u00a0')
        }
        return "$day à ${Fmt.clock(ms, ZONE)}"
    }

    /** Compte à rebours : « dans 2 j 5 h », « dans 3 h 10 », « dans 12 min », « maintenant ». */
    fun countdown(ms: Long, now: Long): String {
        val min = ceil((ms - now) / 60_000.0).toLong()
        if (min <= 0) return "maintenant"
        if (min < 60) return "dans $min${NBSP}min"
        val h = min / 60
        if (h < 24) return "dans $h${NBSP}h$NBSP${(min % 60).toString().padStart(2, '0')}"
        return "dans ${h / 24}${NBSP}j$NBSP${h % 24}${NBSP}h"
    }

    /** Message d'erreur si l'heure de départ n'est pas acceptée par le serveur, sinon null. */
    fun check(startsAt: Long, now: Long): String? = when {
        startsAt < now + AnnounceLimits.MIN_LEAD_MS -> "Choisissez une heure de départ à venir (dans 5 minutes au moins)."
        startsAt > now + AnnounceLimits.MAX_LEAD_MS -> "Une sortie s’annonce 60 jours à l’avance au plus."
        else -> null
    }
}
