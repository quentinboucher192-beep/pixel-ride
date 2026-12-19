package fr.pixelride.app.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import fr.pixelride.app.BuildConfig
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.notify.Notifier

/**
 * Résultat de l'installation d'une mise à jour (PackageInstaller) et fin de la mise à jour
 * (MY_PACKAGE_REPLACED, reçu par la nouvelle version : petite notification, fichiers supprimés).
 */
class UpdateReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val container = (context.applicationContext as PixelRideApp).container
        when (intent.action) {
            Intent.ACTION_MY_PACKAGE_REPLACED -> {
                container.updater.onUpdated()
                container.notifier.alert(
                    "Que des watts est à jour",
                    "Version ${BuildConfig.VERSION_NAME.removeSuffix("-debug")} installée.",
                    Notifier.ID_UPDATE,
                )
            }
            ACTION_STATUS -> {
                val version = intent.getStringExtra(EXTRA_VERSION).orEmpty()
                when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                    PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                        val confirm: Intent? = if (Build.VERSION.SDK_INT >= 33) {
                            intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                        } else {
                            @Suppress("DEPRECATION")
                            intent.getParcelableExtra(Intent.EXTRA_INTENT)
                        }
                        if (confirm != null) container.updater.onNeedsConfirmation(confirm, version)
                    }
                    // Succès : Android redémarre l'appli, MY_PACKAGE_REPLACED prend le relais.
                    PackageInstaller.STATUS_SUCCESS -> Unit
                    else -> container.updater.onInstallFailed(status, intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE))
                }
            }
        }
    }

    companion object {
        const val ACTION_STATUS = "fr.pixelride.app.UPDATE_STATUS"
        const val EXTRA_VERSION = "version"
    }
}
