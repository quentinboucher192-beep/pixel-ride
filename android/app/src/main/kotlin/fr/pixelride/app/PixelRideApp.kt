package fr.pixelride.app

import android.app.Application
import org.osmdroid.config.Configuration
import java.io.File

class PixelRideApp : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
        container.notifier.createChannels()
        // osmdroid : identifiant exigé par la politique d'usage des tuiles OpenStreetMap, cache privé.
        Configuration.getInstance().apply {
            load(this@PixelRideApp, getSharedPreferences("osmdroid", MODE_PRIVATE))
            userAgentValue = "PixelRide-Android/${BuildConfig.VERSION_NAME}"
            osmdroidBasePath = File(cacheDir, "osmdroid")
            osmdroidTileCache = File(cacheDir, "osmdroid/tiles")
        }
    }
}
