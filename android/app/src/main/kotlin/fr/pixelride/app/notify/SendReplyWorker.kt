package fr.pixelride.app.notify

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.data.db.MessageDao
import fr.pixelride.app.data.db.MessageEntity
import fr.pixelride.app.data.db.ReplyEntity
import fr.pixelride.core.api.ApiException
import java.util.concurrent.TimeUnit

/** File des réponses du cycliste : enregistrées tout de suite, envoyées dès que le réseau est là. */
class ReplyRepository(private val context: Context, private val dao: MessageDao) {
    suspend fun enqueue(sessionId: String, text: String) {
        dao.insertReply(ReplyEntity(sessionId = sessionId, text = text, createdAt = System.currentTimeMillis()))
        val request = OneTimeWorkRequestBuilder<SendReplyWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }

    companion object {
        const val WORK_NAME = "pixelride-send-replies"
    }
}

class SendReplyWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val container = (applicationContext as PixelRideApp).container
        val api = container.api() ?: return Result.failure()
        val dao = container.db.messageDao()
        while (true) {
            val reply = dao.firstReply() ?: return Result.success()
            try {
                val message = api.sendMessage(reply.sessionId, reply.text)
                dao.insert(MessageEntity.from(reply.sessionId, message.copy(fromRider = true), System.currentTimeMillis()))
                dao.deleteReply(reply.id)
            } catch (e: ApiException) {
                val http = e as? ApiException.Http
                if (http == null || http.retryable || http.isAuthError) {
                    return if (runAttemptCount < MAX_ATTEMPTS) Result.retry() else giveUp(container.notifier, dao, reply, e)
                }
                giveUp(container.notifier, dao, reply, e)
            }
        }
    }

    private suspend fun giveUp(notifier: Notifier, dao: MessageDao, reply: ReplyEntity, e: ApiException): Result {
        dao.deleteReply(reply.id)
        notifier.alert("Réponse non envoyée", "« ${reply.text} » : ${e.userMessage}", Notifier.ID_REPLY_FAILED)
        return Result.success()
    }

    private companion object {
        const val MAX_ATTEMPTS = 20
    }
}
