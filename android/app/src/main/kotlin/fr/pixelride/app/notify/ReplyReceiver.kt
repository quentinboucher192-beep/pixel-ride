package fr.pixelride.app.notify

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import fr.pixelride.app.PixelRideApp
import fr.pixelride.core.messages.QuickReplies
import kotlinx.coroutines.launch

/**
 * Réponses depuis la notification d'un message (ou depuis la montre si Garmin Connect relaie les
 * actions) : réponses rapides ou réponse libre. La réponse est mise en file (Room) puis envoyée par
 * [SendReplyWorker] dès que le réseau le permet.
 */
class ReplyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val sessionId = intent.getStringExtra(EXTRA_SESSION) ?: return
        val notificationId = intent.getIntExtra(EXTRA_NOTIFICATION_ID, 0)
        val raw = when (intent.action) {
            ACTION_QUICK_REPLY -> intent.getStringExtra(EXTRA_TEXT)
            ACTION_FREE_REPLY -> RemoteInput.getResultsFromIntent(intent)?.getCharSequence(KEY_REPLY)?.toString()
            else -> null
        }
        // Retirer la notification arrête aussi l'indicateur d'envoi de la réponse libre.
        if (notificationId != 0) NotificationManagerCompat.from(context).cancel(notificationId)
        val text = raw?.let { QuickReplies.sanitize(it) } ?: return
        val container = (context.applicationContext as PixelRideApp).container
        val pending = goAsync()
        container.appScope.launch {
            try {
                container.replies.enqueue(sessionId, text)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val ACTION_QUICK_REPLY = "fr.pixelride.action.QUICK_REPLY"
        const val ACTION_FREE_REPLY = "fr.pixelride.action.FREE_REPLY"
        const val EXTRA_SESSION = "fr.pixelride.extra.SESSION"
        const val EXTRA_TEXT = "fr.pixelride.extra.TEXT"
        const val EXTRA_NOTIFICATION_ID = "fr.pixelride.extra.NOTIFICATION_ID"
        const val KEY_REPLY = "fr.pixelride.reply"
    }
}
