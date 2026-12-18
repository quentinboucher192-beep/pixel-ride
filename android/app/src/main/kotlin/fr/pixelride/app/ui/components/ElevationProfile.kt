package fr.pixelride.app.ui.components

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.core.format.Fmt
import fr.pixelride.core.model.Checkpoint
import fr.pixelride.core.model.Segment
import fr.pixelride.core.profile.RouteProfile
import kotlin.math.max
import kotlin.math.min

/**
 * Profil d'altitude dessiné en colonnes pixelisées : segments en couleur, checkpoints en repères
 * verticaux, position du cycliste (distance parcourue sur le parcours) en rose.
 */
@Composable
fun ElevationProfile(
    profile: RouteProfile,
    modifier: Modifier = Modifier,
    segments: List<Segment> = emptyList(),
    checkpoints: List<Checkpoint> = emptyList(),
    riderDistM: Double? = null,
    color: Color = Px.Cyan,
) {
    val measurer = rememberTextMeasurer()
    val labelStyle = PxText.BodyS.copy(color = Px.Light)
    val topLabel = remember(profile) { Fmt.meters(profile.maxEle) }
    val bottomLabel = remember(profile) { Fmt.meters(profile.minEle) }
    val distLabel = remember(profile) { Fmt.km(profile.totalDist) }
    Canvas(
        modifier = modifier
            .background(Px.Night0)
            .border(2.dp, Px.Ink, RectangleShape),
    ) {
        val pad = 6.dp.toPx()
        val labelH = 18.dp.toPx()
        val w = size.width - 2 * pad
        val h = size.height - 2 * pad - labelH
        if (w <= 0 || h <= 0 || profile.size < 2) return@Canvas
        val pixel = 4.dp.toPx()
        val columns = max(8, (w / pixel).toInt())
        val colW = w / columns
        val elev = profile.elevationColumns(columns)
        val range = max(20.0, profile.maxEle - profile.minEle)
        val base = profile.minEle - range * 0.08
        val span = range * 1.16
        fun yOf(e: Double) = (pad + h - ((e - base) / span) * h).toFloat()
        fun xOf(d: Double) = (pad + (d / profile.totalDist) * w).toFloat()

        // Segments (bandes de fond).
        for (s in segments) {
            val x0 = xOf(max(0.0, s.startM))
            val x1 = xOf(min(profile.totalDist, s.endM))
            val c = Px.parse(s.color, if (s.kind == "boss") Px.Red else Px.Purple)
            drawRect(c.copy(alpha = 0.25f), topLeft = Offset(x0, pad), size = Size(max(1f, x1 - x0), h))
        }
        // Colonnes du relief, en marches d'escalier.
        val done = riderDistM?.let { (it / profile.totalDist).coerceIn(0.0, 1.0) } ?: -1.0
        for (i in 0 until columns) {
            val top = yOf(elev[i])
            val x = pad + i * colW
            val passed = done >= 0 && (i + 0.5) / columns <= done
            val fill = if (passed) Px.Grey else color
            val snapped = (top / pixel).toInt() * pixel
            drawRect(fill.copy(alpha = 0.35f), topLeft = Offset(x, snapped), size = Size(colW, pad + h - snapped))
            drawRect(fill, topLeft = Offset(x, snapped), size = Size(colW, pixel))
        }
        // Checkpoints.
        for (cp in checkpoints) {
            val x = xOf(cp.distM.coerceIn(0.0, profile.totalDist))
            drawRect(Px.Yellow, topLeft = Offset(x - pixel / 4, pad), size = Size(pixel / 2, h))
            drawRect(Px.Yellow, topLeft = Offset(x - pixel, pad), size = Size(pixel * 2, pixel * 2))
        }
        // Cycliste.
        if (riderDistM != null) {
            val d = riderDistM.coerceIn(0.0, profile.totalDist)
            val x = xOf(d)
            val y = yOf(profile.at(d).ele)
            drawRect(Color.Black, topLeft = Offset(x - pixel * 1.5f + 2, y - pixel * 3 + 2), size = Size(pixel * 3, pixel * 3))
            drawRect(Px.Pink, topLeft = Offset(x - pixel * 1.5f, y - pixel * 3), size = Size(pixel * 3, pixel * 3))
        }
        // Libellés.
        drawText(measurer, topLabel, topLeft = Offset(pad + 2, pad), style = labelStyle)
        drawText(measurer, bottomLabel, topLeft = Offset(pad + 2, pad + h - 20.dp.toPx()), style = labelStyle)
        val distLayout = measurer.measure(distLabel, labelStyle)
        drawText(distLayout, topLeft = Offset(size.width - pad - distLayout.size.width, pad + h + 2))
        drawText(measurer, "0", topLeft = Offset(pad, pad + h + 2), style = labelStyle)
    }
}
