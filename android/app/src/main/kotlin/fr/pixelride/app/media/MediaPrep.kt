package fr.pixelride.app.media

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.exifinterface.media.ExifInterface
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.Presentation
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.EditedMediaItemSequence
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import java.io.File
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/**
 * Préparation des photos et vidéos avant l'envoi : plus légères, et sans les métadonnées cachées
 * (lieu, appareil, date) puisque l'image est réencodée. Le serveur nettoie lui aussi ce qu'il reçoit.
 */
object MediaPrep {
    /** Plus grand côté d'une photo envoyée. */
    const val PHOTO_MAX_PX = 1600
    const val PHOTO_QUALITY = 85

    /** Image d'attente d'une vidéo. */
    const val POSTER_MAX_PX = 640

    /** Durée gardée d'une vidéo (le début). */
    const val VIDEO_MAX_S = 30

    /** Vidéo réduite en 720p (petit côté) et environ 2,5 Mbit/s : ~10 Mo pour 30 s. */
    const val VIDEO_SHORT_SIDE = 720
    const val VIDEO_BITRATE = 2_500_000

    data class VideoInfo(val durationMs: Long, val width: Int, val height: Int, val rotation: Int)

    /** Photo redressée (orientation EXIF), réduite à [PHOTO_MAX_PX] et réenregistrée en JPEG sans métadonnées. */
    fun preparePhoto(src: File, dest: File): Boolean {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(src.path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return false
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= PHOTO_MAX_PX) sample *= 2
        val decoded = BitmapFactory.decodeFile(src.path, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return false
        val orientation = runCatching {
            ExifInterface(src.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        }.getOrDefault(ExifInterface.ORIENTATION_NORMAL)
        val m = Matrix()
        val scale = min(1f, PHOTO_MAX_PX / max(decoded.width, decoded.height).toFloat())
        if (scale < 1f) m.postScale(scale, scale)
        when (orientation) {
            ExifInterface.ORIENTATION_ROTATE_90 -> m.postRotate(90f)
            ExifInterface.ORIENTATION_ROTATE_180 -> m.postRotate(180f)
            ExifInterface.ORIENTATION_ROTATE_270 -> m.postRotate(270f)
            ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> m.postScale(-1f, 1f)
            ExifInterface.ORIENTATION_FLIP_VERTICAL -> m.postScale(1f, -1f)
            ExifInterface.ORIENTATION_TRANSPOSE -> {
                m.postRotate(90f)
                m.postScale(-1f, 1f)
            }
            ExifInterface.ORIENTATION_TRANSVERSE -> {
                m.postRotate(270f)
                m.postScale(-1f, 1f)
            }
        }
        val out = if (m.isIdentity) decoded else Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, m, true)
        return try {
            dest.outputStream().use { out.compress(Bitmap.CompressFormat.JPEG, PHOTO_QUALITY, it) }
        } finally {
            if (out !== decoded) out.recycle()
            decoded.recycle()
        }
    }

    fun videoInfo(file: File): VideoInfo? {
        val r = MediaMetadataRetriever()
        return try {
            r.setDataSource(file.path)
            val d = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: return null
            VideoInfo(
                durationMs = d,
                width = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0,
                height = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0,
                rotation = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0,
            )
        } catch (e: RuntimeException) {
            null
        } finally {
            runCatching { r.release() }
        }
    }

    /** Image d'attente (JPEG, [POSTER_MAX_PX] au plus) prise vers la première demi-seconde de la vidéo. */
    fun makePoster(video: File, dest: File): Boolean {
        val r = MediaMetadataRetriever()
        try {
            r.setDataSource(video.path)
            val frame = r.getFrameAtTime(500_000, MediaMetadataRetriever.OPTION_CLOSEST_SYNC) ?: r.getFrameAtTime() ?: return false
            val rotation = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull() ?: 0
            val w = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: frame.width
            val h = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: frame.height
            val m = Matrix()
            val scale = min(1f, POSTER_MAX_PX / max(frame.width, frame.height).toFloat())
            if (scale < 1f) m.postScale(scale, scale)
            // Selon les versions d'Android, l'image rendue est déjà tournée ou non : on compare au sens d'affichage.
            val shownPortrait = if (rotation % 180 != 0) w > h else h > w
            val framePortrait = frame.height > frame.width
            if (rotation % 180 != 0 && w != h && framePortrait != shownPortrait) m.postRotate(rotation.toFloat())
            val out = if (m.isIdentity) frame else Bitmap.createBitmap(frame, 0, 0, frame.width, frame.height, m, true)
            return try {
                dest.outputStream().use { out.compress(Bitmap.CompressFormat.JPEG, 80, it) }
            } finally {
                if (out !== frame) out.recycle()
                frame.recycle()
            }
        } catch (e: RuntimeException) {
            return false
        } finally {
            runCatching { r.release() }
        }
    }

    /** Fichier MP4 (« ftyp » en tête). */
    fun isMp4(file: File): Boolean = runCatching {
        file.inputStream().use { input ->
            val head = ByteArray(8)
            input.read(head) == 8 && String(head, 4, 4, Charsets.US_ASCII) == "ftyp"
        }
    }.getOrDefault(false)

    /**
     * Réencode une vidéo en MP4 H.264/AAC : début de [VIDEO_MAX_S] s, 720p au plus, HDR ramené en SDR.
     * Media3 Transformer s'utilise depuis le fil principal ; l'annulation de la coroutine arrête l'export.
     */
    @OptIn(UnstableApi::class)
    suspend fun transcodeVideo(context: Context, src: File, dest: File, info: VideoInfo) = withContext(Dispatchers.Main) {
        suspendCancellableCoroutine { cont ->
            val item = MediaItem.Builder().setUri(Uri.fromFile(src)).apply {
                if (info.durationMs > VIDEO_MAX_S * 1000L) {
                    setClippingConfiguration(MediaItem.ClippingConfiguration.Builder().setEndPositionMs(VIDEO_MAX_S * 1000L).build())
                }
            }.build()
            val shortSide = min(info.width, info.height)
            val effects = if (shortSide > VIDEO_SHORT_SIDE) Effects(emptyList(), listOf(Presentation.createForShortSide(VIDEO_SHORT_SIDE))) else Effects.EMPTY
            val edited = EditedMediaItem.Builder(item).setEffects(effects).build()
            val composition = Composition.Builder(EditedMediaItemSequence.Builder(edited).build()).apply {
                if (Build.VERSION.SDK_INT >= 29) setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL)
            }.build()
            val encoders = DefaultEncoderFactory.Builder(context.applicationContext)
                .setRequestedVideoEncoderSettings(VideoEncoderSettings.Builder().setBitrate(VIDEO_BITRATE).build())
                .setEnableFallback(true)
                .build()
            val transformer = Transformer.Builder(context.applicationContext)
                .setVideoMimeType(MimeTypes.VIDEO_H264)
                .setAudioMimeType(MimeTypes.AUDIO_AAC)
                .setEncoderFactory(encoders)
                .addListener(object : Transformer.Listener {
                    override fun onCompleted(composition: Composition, exportResult: ExportResult) {
                        if (cont.isActive) cont.resume(Unit)
                    }

                    override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
                        if (cont.isActive) cont.resumeWithException(exportException)
                    }
                })
                .build()
            transformer.start(composition, dest.path)
            cont.invokeOnCancellation { Handler(Looper.getMainLooper()).post { runCatching { transformer.cancel() } } }
        }
    }
}
