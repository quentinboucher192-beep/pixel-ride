package fr.pixelride.app.media

import android.content.Context
import android.net.Uri
import android.provider.MediaStore
import androidx.core.content.FileProvider
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.data.db.MessageEntity
import fr.pixelride.app.notify.Notifier
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.model.MediaLimits
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.withContext

/**
 * File des photos et vidéos de la sortie : le fichier est copié dans l'appli tout de suite, puis
 * réduit et envoyé en arrière-plan dès que le réseau est là (même si l'écran est éteint).
 */
class MediaRepository(private val context: Context) {
    private val outbox = File(context.filesDir, "media-outbox")
    private val captures = File(context.cacheDir, "capture")

    /** Fichier où l'appli Appareil photo enregistre la prise, et son adresse partagée avec elle. */
    fun newCapture(video: Boolean): Pair<File, Uri> {
        captures.mkdirs()
        val file = File(captures, "${System.currentTimeMillis()}-${UUID.randomUUID().toString().take(8)}.${if (video) "mp4" else "jpg"}")
        return file to FileProvider.getUriForFile(context, "${context.packageName}.files", file)
    }

    /** Prise de l'appareil photo terminée : le fichier rejoint la file d'envoi. */
    suspend fun enqueueCapture(sessionId: String, file: File, video: Boolean, t: Long, caption: String) = withContext(Dispatchers.IO) {
        val dir = newItemDir()
        if (!file.renameTo(File(dir, RAW))) {
            file.copyTo(File(dir, RAW), overwrite = true)
            file.delete()
        }
        schedule(sessionId, dir, video, t, caption)
    }

    /** Photo ou vidéo choisie dans la galerie : copiée (l'accès au fichier ne dure pas). */
    suspend fun enqueuePicked(sessionId: String, uri: Uri, video: Boolean, t: Long, caption: String) = withContext(Dispatchers.IO) {
        val dir = newItemDir()
        try {
            val input = context.contentResolver.openInputStream(uri) ?: throw IOException("Fichier inaccessible.")
            input.use { inp -> File(dir, RAW).outputStream().use { inp.copyTo(it) } }
        } catch (e: IOException) {
            dir.deleteRecursively()
            throw e
        }
        schedule(sessionId, dir, video, t, caption)
    }

    /** Heure de prise de vue d'un fichier de la galerie (null si inconnue). */
    fun takenAt(uri: Uri): Long? = runCatching {
        context.contentResolver.query(uri, arrayOf(MediaStore.MediaColumns.DATE_TAKEN), null, null, null)?.use { c ->
            if (c.moveToFirst() && !c.isNull(0)) c.getLong(0).takeIf { it > 0 } else null
        }
    }.getOrNull()

    /** Vidéo ou photo d'après le type du fichier choisi. */
    fun isVideo(uri: Uri): Boolean = context.contentResolver.getType(uri)?.startsWith("video/") == true

    /** Envois de la sortie [sessionId] (en cours, réussis ou abandonnés). */
    fun observe(sessionId: String): Flow<List<WorkInfo>> = WorkManager.getInstance(context).getWorkInfosByTagFlow(sessionTag(sessionId))

    private fun newItemDir(): File = File(outbox, UUID.randomUUID().toString()).apply { mkdirs() }

    private fun schedule(sessionId: String, dir: File, video: Boolean, t: Long, caption: String) {
        val request = OneTimeWorkRequestBuilder<MediaUploadWorker>()
            .setInputData(
                workDataOf(
                    KEY_SESSION to sessionId,
                    KEY_DIR to dir.path,
                    KEY_VIDEO to video,
                    KEY_T to t,
                    KEY_CAPTION to caption.take(MediaLimits.MAX_CAPTION_LENGTH),
                ),
            )
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .addTag(TAG)
            .addTag(sessionTag(sessionId))
            .build()
        WorkManager.getInstance(context).enqueue(request)
    }

    companion object {
        const val TAG = "media"
        const val RAW = "raw"
        const val KEY_SESSION = "session"
        const val KEY_DIR = "dir"
        const val KEY_VIDEO = "video"
        const val KEY_T = "t"
        const val KEY_CAPTION = "caption"
        const val KEY_MESSAGE = "message"
        const val KEY_ERROR = "error"
        const val KEY_STEP = "step"
        const val STEP_PREPARING = "preparing"
        const val STEP_SENDING = "sending"

        fun sessionTag(sessionId: String) = "media:$sessionId"
    }
}

/** Réduit puis envoie une photo ou une vidéo ; réessaie tant que le réseau ou le serveur font défaut. */
class MediaUploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val container = (applicationContext as PixelRideApp).container
        val sessionId = inputData.getString(MediaRepository.KEY_SESSION) ?: return Result.failure()
        val dir = File(inputData.getString(MediaRepository.KEY_DIR) ?: return Result.failure())
        val video = inputData.getBoolean(MediaRepository.KEY_VIDEO, false)
        val t = inputData.getLong(MediaRepository.KEY_T, System.currentTimeMillis())
        val caption = inputData.getString(MediaRepository.KEY_CAPTION).orEmpty()
        val what = if (video) "Vidéo" else "Photo"
        val api = container.api() ?: return giveUp(container.notifier, dir, what, "Serveur non configuré.")

        val ready = File(dir, if (video) "ready.mp4" else "ready.jpg")
        val poster = File(dir, "poster.jpg")
        if (!ready.exists()) {
            setProgress(workDataOf(MediaRepository.KEY_STEP to MediaRepository.STEP_PREPARING))
            val raw = File(dir, MediaRepository.RAW)
            if (!raw.exists()) return giveUp(container.notifier, dir, what, "Fichier introuvable.")
            val error = if (video) prepareVideo(raw, ready) else preparePhoto(raw, ready)
            if (error != null) return giveUp(container.notifier, dir, what, error)
            raw.delete()
            if (video && !poster.exists()) {
                val tmp = File(dir, "poster.tmp")
                if (withContext(Dispatchers.IO) { MediaPrep.makePoster(ready, tmp) } && tmp.length() <= MediaLimits.MAX_POSTER_BYTES) tmp.renameTo(poster)
                tmp.delete()
            }
        }

        setProgress(workDataOf(MediaRepository.KEY_STEP to MediaRepository.STEP_SENDING))
        return try {
            val message = api.uploadMedia(sessionId, ready, video, t, caption, poster.takeIf { it.exists() })
            container.db.messageDao().insert(MessageEntity.from(sessionId, message.copy(fromRider = true), System.currentTimeMillis()))
            dir.deleteRecursively()
            Result.success(
                workDataOf(
                    MediaRepository.KEY_MESSAGE to message.id,
                    MediaRepository.KEY_VIDEO to video,
                    MediaRepository.KEY_CAPTION to caption,
                    MediaRepository.KEY_T to t,
                ),
            )
        } catch (e: ApiException) {
            val http = e as? ApiException.Http
            if ((http == null || http.retryable || http.isAuthError) && runAttemptCount < MAX_ATTEMPTS) {
                Result.retry()
            } else {
                giveUp(container.notifier, dir, what, e.userMessage)
            }
        }
    }

    private suspend fun preparePhoto(raw: File, ready: File): String? = withContext(Dispatchers.IO) {
        val tmp = File(ready.parentFile, "ready.tmp")
        val ok = runCatching { MediaPrep.preparePhoto(raw, tmp) }.getOrDefault(false)
        when {
            !ok -> "Photo illisible (format non pris en charge)."
            tmp.length() > MediaLimits.MAX_PHOTO_BYTES -> "Photo trop lourde."
            !tmp.renameTo(ready) -> "Enregistrement impossible."
            else -> null
        }.also { tmp.delete() }
    }

    /** Vidéo réduite ; si le téléphone ne sait pas la réencoder, l'originale part si elle respecte les limites. */
    private suspend fun prepareVideo(raw: File, ready: File): String? {
        val info = withContext(Dispatchers.IO) { MediaPrep.videoInfo(raw) } ?: return "Vidéo illisible."
        val tmp = File(ready.parentFile, "ready.tmp")
        val transcoded = try {
            MediaPrep.transcodeVideo(applicationContext, raw, tmp, info)
            tmp.length() in 1..MediaLimits.MAX_VIDEO_BYTES
        } catch (e: CancellationException) {
            tmp.delete()
            throw e
        } catch (e: Exception) {
            false
        }
        if (transcoded && tmp.renameTo(ready)) return null
        tmp.delete()
        return when {
            !MediaPrep.isMp4(raw) -> "Vidéo impossible à convertir sur ce téléphone."
            raw.length() > MediaLimits.MAX_VIDEO_BYTES -> "Vidéo trop lourde (50 Mo au plus) et impossible à réduire sur ce téléphone."
            info.durationMs > MediaLimits.MAX_VIDEO_S * 1000L -> "Vidéo trop longue (${MediaLimits.MAX_VIDEO_S} s au plus) et impossible à couper sur ce téléphone."
            !raw.renameTo(ready) -> "Enregistrement impossible."
            else -> null
        }
    }

    private fun giveUp(notifier: Notifier, dir: File, what: String, reason: String): Result {
        dir.deleteRecursively()
        notifier.alert("$what non envoyée", reason, Notifier.ID_MEDIA_FAILED)
        return Result.failure(Data.Builder().putString(MediaRepository.KEY_ERROR, "$what non envoyée : $reason").build())
    }

    private companion object {
        const val MAX_ATTEMPTS = 30
    }
}
