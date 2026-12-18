package fr.pixelride.app.ui.components

import android.annotation.SuppressLint
import android.content.Context
import android.view.MotionEvent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.drawable.BitmapDrawable
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.core.format.Labels
import fr.pixelride.core.model.Checkpoint
import org.osmdroid.tileprovider.tilesource.TileSourceFactory
import org.osmdroid.util.BoundingBox
import org.osmdroid.util.GeoPoint
import org.osmdroid.views.CustomZoomButtonsController
import org.osmdroid.views.MapView
import org.osmdroid.views.overlay.CopyrightOverlay
import org.osmdroid.views.overlay.Marker
import org.osmdroid.views.overlay.Polyline

/** Données affichées sur la carte. */
data class MapContent(
    val path: List<Pair<Double, Double>>,
    val color: Color,
    val checkpoints: List<Checkpoint> = emptyList(),
    /** Position du cycliste (lat, lon), si connue. */
    val rider: Pair<Double, Double>? = null,
    /** Centrer la carte sur le cycliste à chaque mise à jour. */
    val followRider: Boolean = false,
)

@SuppressLint("ClickableViewAccessibility")
private class MapHolder(context: Context) {
    val map = MapView(context)
    val route = Polyline(map)
    val routeShadow = Polyline(map)
    val checkpointMarkers = mutableListOf<Marker>()
    val rider = Marker(map)
    var fittedPath: List<Pair<Double, Double>>? = null
    var lastCheckpoints: List<Checkpoint>? = null

    init {
        map.setTileSource(TileSourceFactory.MAPNIK)
        map.setMultiTouchControls(true)
        // Dans un écran qui défile, la carte garde pour elle les gestes (déplacement, zoom).
        map.setOnTouchListener { v, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> v.parent?.requestDisallowInterceptTouchEvent(true)
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> v.parent?.requestDisallowInterceptTouchEvent(false)
            }
            false
        }
        map.zoomController.setVisibility(CustomZoomButtonsController.Visibility.SHOW_AND_FADEOUT)
        map.isTilesScaledToDpi = true
        map.minZoomLevel = 4.0
        map.maxZoomLevel = 19.0
        routeShadow.outlinePaint.apply {
            color = android.graphics.Color.BLACK
            strokeWidth = 14f
            strokeCap = Paint.Cap.SQUARE
        }
        route.outlinePaint.apply {
            strokeWidth = 8f
            strokeCap = Paint.Cap.SQUARE
        }
        rider.setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_CENTER)
        rider.icon = squareIcon(context, Px.Pink.toArgb(), 22)
        rider.title = "Ma position"
        map.overlays.add(routeShadow)
        map.overlays.add(route)
        map.overlays.add(CopyrightOverlay(context))
    }

    fun update(context: Context, content: MapContent) {
        route.outlinePaint.color = content.color.toArgb()
        if (fittedPath !== content.path) {
            val points = content.path.map { GeoPoint(it.first, it.second) }
            route.setPoints(points)
            routeShadow.setPoints(points)
            if (points.size >= 2 && !content.followRider) fit(points)
            fittedPath = content.path
        }
        if (lastCheckpoints != content.checkpoints) {
            checkpointMarkers.forEach { map.overlays.remove(it) }
            checkpointMarkers.clear()
            content.checkpoints.forEach { cp ->
                val m = Marker(map)
                m.position = GeoPoint(cp.lat, cp.lon)
                m.setAnchor(Marker.ANCHOR_CENTER, Marker.ANCHOR_CENTER)
                m.icon = squareIcon(context, Px.Yellow.toArgb(), 16)
                m.title = cp.name
                m.snippet = Labels.checkpointKind(cp.kind) + if (cp.note.isNotBlank()) " — " + cp.note else ""
                checkpointMarkers += m
                map.overlays.add(m)
            }
            lastCheckpoints = content.checkpoints
        }
        val r = content.rider
        if (r != null) {
            val gp = GeoPoint(r.first, r.second)
            rider.position = gp
            if (!map.overlays.contains(rider)) map.overlays.add(rider)
            if (content.followRider) {
                if (map.zoomLevelDouble < 14.0) map.controller.setZoom(16.0)
                map.controller.animateTo(gp)
            }
        } else {
            map.overlays.remove(rider)
        }
        map.invalidate()
    }

    private fun fit(points: List<GeoPoint>) {
        val box = BoundingBox.fromGeoPointsSafe(points)
        val apply = { map.zoomToBoundingBox(box.increaseByScale(1.15f), false, 32) }
        if (map.width > 0 && map.height > 0) apply() else map.post { apply() }
    }
}

/** Petit carré plein bordé de noir (marqueur « pixel »). */
private fun squareIcon(context: Context, argb: Int, sizeDp: Int): BitmapDrawable {
    val px = (sizeDp * context.resources.displayMetrics.density).toInt().coerceAtLeast(8)
    val bmp = Bitmap.createBitmap(px, px, Bitmap.Config.ARGB_8888)
    val c = Canvas(bmp)
    val paint = Paint().apply { isAntiAlias = false }
    paint.color = android.graphics.Color.BLACK
    c.drawRect(0f, 0f, px.toFloat(), px.toFloat(), paint)
    paint.color = argb
    val b = px / 5f
    c.drawRect(b, b, px - b, px - b, paint)
    return BitmapDrawable(context.resources, bmp)
}

/** Vraie carte (OpenStreetMap via osmdroid) : tracé, checkpoints et position du cycliste. */
@Composable
fun RouteMap(content: MapContent, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val holder = remember { MapHolder(context) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> holder.map.onResume()
                Lifecycle.Event.ON_PAUSE -> holder.map.onPause()
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) holder.map.onResume()
        onDispose {
            lifecycle.removeObserver(observer)
            holder.map.onPause()
            holder.map.onDetach()
        }
    }
    AndroidView(
        factory = { holder.map },
        modifier = modifier,
        update = { holder.update(context, content) },
    )
}
