package fr.pixelride.app.util

import android.content.Context
import android.content.Intent
import fr.pixelride.core.recording.ShareText

/** Feuille de partage Android pour envoyer le lien du direct aux amis. */
fun shareLiveLink(context: Context, routeName: String, url: String) {
    if (url.isBlank()) return
    val send = Intent(Intent.ACTION_SEND)
        .setType("text/plain")
        .putExtra(Intent.EXTRA_SUBJECT, ShareText.subject(routeName))
        .putExtra(Intent.EXTRA_TEXT, ShareText.body(routeName, url))
    val chooser = Intent.createChooser(send, "Partager le lien du direct").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(chooser)
}
