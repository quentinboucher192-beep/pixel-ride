package fr.pixelride.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import fr.pixelride.app.ui.NavViewModel
import fr.pixelride.app.ui.Screen
import fr.pixelride.app.ui.screens.HistoryScreen
import fr.pixelride.app.ui.screens.LicensesScreen
import fr.pixelride.app.ui.screens.RecordingScreen
import fr.pixelride.app.ui.screens.RouteDetailScreen
import fr.pixelride.app.ui.screens.RoutesScreen
import fr.pixelride.app.ui.screens.SettingsScreen
import fr.pixelride.app.ui.screens.SetupScreen
import fr.pixelride.app.ui.theme.PixelRideTheme
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.core.api.PairingLink

class MainActivity : ComponentActivity() {
    private val nav: NavViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContent {
            PixelRideTheme {
                Box(
                    Modifier
                        .fillMaxSize()
                        .background(Px.Night0)
                        .safeDrawingPadding(),
                ) {
                    Root(nav)
                }
            }
        }
        handleIntent(intent)
    }

    private val updater get() = (application as PixelRideApp).container.updater

    override fun onStart() {
        super.onStart()
        updater.onForeground()
    }

    override fun onStop() {
        super.onStop()
        // Appli quittée : une mise à jour prête peut s'installer (jamais pendant un enregistrement).
        if (!isChangingConfigurations) updater.onBackground()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleIntent(intent)
    }

    private fun handleIntent(intent: Intent?) {
        if (intent != null && intent.getStringExtra(EXTRA_OPEN) == OPEN_RECORDING) {
            nav.openRecording()
            intent.removeExtra(EXTRA_OPEN)
        }
        // quedeswatts://strava : retour de la liaison Strava → réglages (relus au retour).
        val data = intent?.data
        if (intent?.action == Intent.ACTION_VIEW && data?.scheme == "quedeswatts" && data.host == "strava") {
            nav.openSettings()
            intent.data = null
        }
        // quedeswatts://setup?server=…&code=… : appairage par QR code (l'écran SERVEUR demande confirmation).
        if (intent?.action == Intent.ACTION_VIEW && data?.scheme == "quedeswatts" && data.host == "setup") {
            nav.openPairing(PairingLink.parse(data.getQueryParameter("server"), data.getQueryParameter("code")))
            intent.data = null
        }
    }

    companion object {
        const val EXTRA_OPEN = "fr.pixelride.extra.OPEN"
        const val OPEN_RECORDING = "recording"
    }
}

@Composable
private fun Root(nav: NavViewModel) {
    if (!nav.ready.value) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text("QUE DES WATTS", style = PxText.TitleL.copy(color = Px.Yellow))
        }
        return
    }
    BackHandler(enabled = nav.stack.size > 1) { nav.back() }
    when (val screen = nav.current ?: Screen.Routes) {
        Screen.Setup -> SetupScreen(
            canGoBack = nav.stack.size > 1,
            onBack = { nav.back() },
            onSaved = { if (nav.stack.size > 1) nav.back() else nav.resetTo(Screen.Routes) },
            pairing = nav.pairing.value,
            pairingInvalid = nav.pairingInvalid.value,
            onPairingDone = {
                nav.pairing.value = null
                nav.pairingInvalid.value = false
            },
        )
        Screen.Routes -> RoutesScreen(
            onOpenRoute = { nav.push(Screen.RouteDetail(it)) },
            onOpenRecording = { nav.openRecording() },
            onOpenHistory = { nav.push(Screen.History) },
            onOpenSettings = { nav.push(Screen.Settings) },
        )
        is Screen.RouteDetail -> RouteDetailScreen(
            routeId = screen.routeId,
            onBack = { nav.back() },
            onRecordingStarted = { nav.openRecording() },
        )
        Screen.Recording -> RecordingScreen(
            onBack = { nav.back() },
            onExit = { nav.resetTo(Screen.Routes) },
        )
        Screen.History -> HistoryScreen(onBack = { nav.back() })
        Screen.Settings -> SettingsScreen(
            onBack = { nav.back() },
            onEditServer = { nav.push(Screen.Setup) },
            onLicenses = { nav.push(Screen.Licenses) },
        )
        Screen.Licenses -> LicensesScreen(onBack = { nav.back() })
    }
}
