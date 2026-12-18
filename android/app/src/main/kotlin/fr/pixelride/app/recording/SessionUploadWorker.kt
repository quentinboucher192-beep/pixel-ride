package fr.pixelride.app.recording

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import fr.pixelride.app.PixelRideApp
import fr.pixelride.core.upload.ControlType
import fr.pixelride.core.upload.Uploader
import java.util.concurrent.TimeUnit

/**
 * Termine l'envoi d'une session quand le service n'est plus là pour le faire :
 * - `finish = true` (STOP sans réseau) : vide le tampon, transmet l'arrêt et range la sortie ;
 * - `finish = false` (service tué sans pouvoir redémarrer) : vide seulement le tampon.
 * WorkManager relance le travail avec une attente croissante tant que le réseau manque.
 */
class SessionUploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val sessionId = inputData.getString(KEY_SESSION) ?: return Result.failure()
        val finish = inputData.getBoolean(KEY_FINISH, false)
        val container = (applicationContext as PixelRideApp).container
        val api = container.api() ?: return Result.retry()
        val outbox = container.outbox
        if (finish && outbox.controls(sessionId).none { it.type == ControlType.STOP }) {
            outbox.addControl(sessionId, ControlType.STOP, maxOf(System.currentTimeMillis(), (outbox.lastPointTime(sessionId) ?: 0L) + 1))
        }
        val inbox = container.newInbox(api, socketAck = null)
        val listener = object : Uploader.Listener {
            override suspend fun onPointsResponse(sessionId: String, response: fr.pixelride.core.model.PointsResponse, sentCount: Int) {
                if (response.messages.isNotEmpty()) inbox.onMessages(sessionId, response.messages)
                response.stats?.let { container.updateRideStats(sessionId, it) }
            }
        }
        return when (val result = Uploader(api, outbox).drain(sessionId, listener)) {
            is Uploader.Result.Drained -> {
                if (result.finished) {
                    container.finalizeRide(sessionId, result.stopResponse?.summary, status = "finished")
                    container.notifier.alert("Sortie terminée", "Les derniers points et l'arrivée ont été envoyés.", fr.pixelride.app.notify.Notifier.ID_SESSION_END)
                }
                Result.success()
            }
            is Uploader.Result.Failed -> when (result.kind) {
                Uploader.FailureKind.SESSION_CLOSED -> {
                    container.finalizeRide(sessionId, null, status = "closed")
                    Result.success()
                }
                else -> if (runAttemptCount < MAX_ATTEMPTS) Result.retry() else Result.failure()
            }
        }
    }

    companion object {
        private const val KEY_SESSION = "sessionId"
        private const val KEY_FINISH = "finish"
        private const val MAX_ATTEMPTS = 200

        fun enqueue(context: Context, sessionId: String, finish: Boolean) {
            val request = OneTimeWorkRequestBuilder<SessionUploadWorker>()
                .setInputData(workDataOf(KEY_SESSION to sessionId, KEY_FINISH to finish))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(
                "pixelride-session-$sessionId",
                if (finish) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP,
                request,
            )
        }

        fun cancel(context: Context, sessionId: String) {
            WorkManager.getInstance(context).cancelUniqueWork("pixelride-session-$sessionId")
        }
    }
}
