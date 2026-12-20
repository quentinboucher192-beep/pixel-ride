package fr.pixelride.app.notify

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import fr.pixelride.app.MainActivity
import fr.pixelride.app.R
import fr.pixelride.core.messages.QuickReplies
import fr.pixelride.core.model.ChatMessage

/**
 * Notifications de Que des watts, sur trois canaux séparés :
 * - « Enregistrement » (importance faible) : uniquement la notification permanente du service ;
 * - « Messages des amis » (importance haute, vibration) : une notification par message,
 *   titre = pseudo, texte = message, relayée par Garmin Connect sur la montre ;
 * - « Alertes » : problèmes à signaler (jeton refusé, réponse non envoyée…).
 * Aucun regroupement : chaque message reste lisible en entier.
 */
class Notifier(private val context: Context) {
    private val manager = NotificationManagerCompat.from(context)

    fun createChannels() {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_RECORDING, "Enregistrement", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Notification permanente pendant l'enregistrement d'une sortie."
                setShowBadge(false)
                enableVibration(false)
                setSound(null, null)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_MESSAGES, "Messages des amis", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Messages envoyés depuis le site pendant le direct (relayés sur la montre par Garmin Connect)."
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 250, 120, 250)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                setShowBadge(true)
            },
        )
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL_ALERTS, "Alertes", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "Problèmes d'enregistrement ou d'envoi."
            },
        )
    }

    /** Vrai si l'appli a le droit de publier des notifications. */
    fun canPost(): Boolean {
        if (!manager.areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return false
        }
        return true
    }

    /** Vrai si le canal « Messages des amis » n'a pas été coupé par l'utilisateur. */
    fun messagesChannelEnabled(): Boolean {
        val ch = context.getSystemService(NotificationManager::class.java).getNotificationChannel(CHANNEL_MESSAGES)
        return ch == null || ch.importance != NotificationManager.IMPORTANCE_NONE
    }

    fun openAppIntent(requestCode: Int = 0): PendingIntent = PendingIntent.getActivity(
        context,
        requestCode,
        Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(MainActivity.EXTRA_OPEN, MainActivity.OPEN_RECORDING),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    /** Notification permanente du service d'enregistrement (canal « Enregistrement »). */
    fun recordingNotification(title: String, text: String, action: NotificationCompat.Action?): Notification =
        NotificationCompat.Builder(context, CHANNEL_RECORDING)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openAppIntent())
            .apply { if (action != null) addAction(action) }
            .build()

    fun messageNotificationId(messageId: String): Int = MESSAGE_ID_BASE + (messageId.hashCode() and 0x7fffffff) % 1_000_000

    /**
     * Publie **une** notification pour un message d'ami, sur le canal « Messages des amis ».
     * Si [sessionId] est fourni, ajoute les réponses rapides et la réponse libre.
     */
    @SuppressLint("MissingPermission")
    fun showFriendMessage(sessionId: String?, message: ChatMessage): Boolean {
        if (!canPost()) return false
        val id = messageNotificationId(message.id)
        val builder = NotificationCompat.Builder(context, CHANNEL_MESSAGES)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(message.author.ifBlank { "Un ami" })
            .setContentText(message.text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message.text))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setWhen(if (message.createdAt > 0) message.createdAt else System.currentTimeMillis())
            .setShowWhen(true)
            .setContentIntent(openAppIntent(id))
        if (sessionId != null) {
            // Android n'affiche que 3 actions : deux réponses rapides en boutons, puis « Répondre », dont
            // la saisie propose les trois réponses rapides (pastilles sur le téléphone, choix sur la montre).
            QuickReplies.ALL.take(2).forEachIndexed { index, reply ->
                val intent = Intent(context, ReplyReceiver::class.java)
                    .setAction(ReplyReceiver.ACTION_QUICK_REPLY)
                    .putExtra(ReplyReceiver.EXTRA_SESSION, sessionId)
                    .putExtra(ReplyReceiver.EXTRA_TEXT, reply)
                    .putExtra(ReplyReceiver.EXTRA_NOTIFICATION_ID, id)
                val pi = PendingIntent.getBroadcast(
                    context,
                    id * 4 + index,
                    intent,
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
                )
                builder.addAction(NotificationCompat.Action.Builder(0, reply, pi).build())
            }
            val replyIntent = Intent(context, ReplyReceiver::class.java)
                .setAction(ReplyReceiver.ACTION_FREE_REPLY)
                .putExtra(ReplyReceiver.EXTRA_SESSION, sessionId)
                .putExtra(ReplyReceiver.EXTRA_NOTIFICATION_ID, id)
            // La réponse libre doit être modifiable par le système (ajout du texte saisi).
            val replyPi = PendingIntent.getBroadcast(
                context,
                id * 4 + 3,
                replyIntent,
                PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val remoteInput = RemoteInput.Builder(ReplyReceiver.KEY_REPLY)
                .setLabel("Votre réponse")
                .setChoices(QuickReplies.ALL.toTypedArray())
                .build()
            builder.addAction(
                NotificationCompat.Action.Builder(0, "Répondre", replyPi)
                    .addRemoteInput(remoteInput)
                    .setAllowGeneratedReplies(true)
                    .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
                    .setShowsUserInterface(false)
                    .build(),
            )
        }
        manager.notify(id, builder.build())
        return true
    }

    @SuppressLint("MissingPermission")
    fun alert(title: String, text: String, id: Int = ID_ALERT) {
        if (!canPost()) return
        val n = NotificationCompat.Builder(context, CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setAutoCancel(true)
            .setContentIntent(openAppIntent(id))
            .build()
        manager.notify(id, n)
    }

    fun cancel(id: Int) = manager.cancel(id)

    companion object {
        const val CHANNEL_RECORDING = "recording"
        const val CHANNEL_MESSAGES = "friends_messages"
        const val CHANNEL_ALERTS = "alerts"
        const val ID_RECORDING = 1
        const val ID_ALERT = 2
        const val ID_REPLY_FAILED = 3
        const val ID_SESSION_END = 4
        const val ID_UPDATE = 5
        const val ID_MEDIA_FAILED = 6
        private const val MESSAGE_ID_BASE = 10_000
    }
}
