package fr.pixelride.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.sp
import fr.pixelride.app.R

/** Palette rétro de 16 couleurs, sombre et néon. */
object Px {
    val Night0 = Color(0xFF0B0B1A)
    val Night1 = Color(0xFF15152B)
    val Night2 = Color(0xFF22224A)
    val Ink = Color(0xFF2E2E5E)
    val Grey = Color(0xFF7A7AAA)
    val Light = Color(0xFFC8C8E8)
    val White = Color(0xFFF4F4FF)
    val Cyan = Color(0xFF22E5FF)
    val Pink = Color(0xFFFF3E9A)
    val Green = Color(0xFF3CFF6B)
    val Yellow = Color(0xFFFFD23F)
    val Orange = Color(0xFFFF8A1F)
    val Red = Color(0xFFFF3B3B)
    val Purple = Color(0xFF9B5CFF)
    val Blue = Color(0xFF3D7BFF)
    val Teal = Color(0xFF1FA89A)

    /** Couleur « #rrggbb » envoyée par le serveur, ou [fallback] si illisible. */
    fun parse(hex: String?, fallback: Color = Yellow): Color {
        val h = hex?.trim()?.removePrefix("#") ?: return fallback
        val v = h.toLongOrNull(16) ?: return fallback
        return when (h.length) {
            6 -> Color(0xFF000000 or v)
            8 -> Color(((v and 0xFF) shl 24) or (v shr 8)) // CSS : #rrggbbaa
            3 -> {
                val r = (v shr 8) and 0xF
                val g = (v shr 4) and 0xF
                val b = v and 0xF
                Color(0xFF000000 or (r * 17 shl 16) or (g * 17 shl 8) or (b * 17))
            }
            else -> fallback
        }
    }
}

val PressStart = FontFamily(Font(R.font.press_start_2p))
val Vt323 = FontFamily(Font(R.font.vt323))
// Press Start 2P dessine les majuscules accentuées (É, À…) à la taille des minuscules : elle est
// réservée aux textes sans accents (logo, STAGE CLEAR). Titres et étiquettes utilisent Silkscreen.
val Silkscreen = FontFamily(Font(R.font.silkscreen))

object PxText {
    val TitleL = TextStyle(fontFamily = PressStart, fontSize = 18.sp, lineHeight = 26.sp, color = Px.White)
    val Title = TextStyle(fontFamily = Silkscreen, fontSize = 18.sp, lineHeight = 24.sp, color = Px.White)
    val TitleS = TextStyle(fontFamily = Silkscreen, fontSize = 14.sp, lineHeight = 19.sp, color = Px.Light)
    val Label = TextStyle(fontFamily = Silkscreen, fontSize = 11.sp, lineHeight = 15.sp, color = Px.Grey)
    val Body = TextStyle(fontFamily = Vt323, fontSize = 22.sp, lineHeight = 24.sp, color = Px.Light)
    val BodyS = TextStyle(fontFamily = Vt323, fontSize = 19.sp, lineHeight = 21.sp, color = Px.Grey)
    val Value = TextStyle(fontFamily = Vt323, fontSize = 34.sp, lineHeight = 34.sp, color = Px.White)
    val ValueXL = TextStyle(fontFamily = Vt323, fontSize = 64.sp, lineHeight = 60.sp, color = Px.White)
}

@Composable
fun PixelRideTheme(content: @Composable () -> Unit) {
    val colors = darkColorScheme(
        primary = Px.Cyan,
        onPrimary = Px.Night0,
        secondary = Px.Pink,
        onSecondary = Px.Night0,
        tertiary = Px.Yellow,
        background = Px.Night0,
        onBackground = Px.Light,
        surface = Px.Night1,
        onSurface = Px.Light,
        surfaceVariant = Px.Night2,
        onSurfaceVariant = Px.Grey,
        error = Px.Red,
        onError = Px.White,
        outline = Px.Ink,
    )
    val typography = Typography(
        titleLarge = PxText.TitleL,
        titleMedium = PxText.Title,
        titleSmall = PxText.TitleS,
        bodyLarge = PxText.Body,
        bodyMedium = PxText.Body,
        bodySmall = PxText.BodyS,
        labelLarge = PxText.TitleS,
        labelMedium = PxText.Label,
        labelSmall = PxText.Label,
    )
    MaterialTheme(colorScheme = colors, typography = typography, content = content)
}
