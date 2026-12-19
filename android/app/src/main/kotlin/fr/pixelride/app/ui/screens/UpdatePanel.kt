package fr.pixelride.app.ui.screens

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import fr.pixelride.app.PixelRideApp
import fr.pixelride.app.ui.components.Banner
import fr.pixelride.app.ui.components.PixelButton
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import fr.pixelride.app.util.Perms
import fr.pixelride.core.format.Fmt

/**
 * RÉGLAGES → MISE À JOUR : version installée, état de la mise à jour automatique, autorisation
 * d'installer et boutons VÉRIFIER / INSTALLER.
 */
@Composable
fun UpdatePanel() {
    val context = LocalContext.current
    val updater = remember { (context.applicationContext as PixelRideApp).container.updater }
    val ui by updater.state.collectAsStateWithLifecycle()
    var refresh by remember { mutableIntStateOf(0) }
    LifecycleResumeEffect(Unit) {
        refresh++
        onPauseOrDispose { }
    }
    val canInstall = remember(refresh) { updater.canInstall() }
    val next = ui.available

    PixelPanel(Modifier.fillMaxWidth(), border = Px.Green) {
        Text("MISE À JOUR", style = PxText.TitleS.copy(color = Px.Green))
        Text(
            "Version installée : ${updater.installedVersion}. L'appli cherche une nouvelle version à chaque ouverture (au plus toutes les 3 h), " +
                "la télécharge puis l'installe quand vous la quittez, jamais pendant un enregistrement.",
            style = PxText.BodyS,
            modifier = Modifier.padding(top = 6.dp),
        )
        val status = when {
            ui.checking -> "Recherche d'une nouvelle version…"
            next != null && ui.downloaded != null ->
                "Téléchargement de la ${next.versionName} : ${Fmt.int(100.0 * ui.downloaded!! / next.size.coerceAtLeast(1))} %"
            next != null && ui.installing -> "Installation de la ${next.versionName}…"
            next != null && ui.needsConfirmation -> "La ${next.versionName} attend votre accord : touchez INSTALLER."
            next != null && ui.ready && ui.waitingForRecording -> "La ${next.versionName} s'installera à la fin de l'enregistrement."
            next != null && ui.ready -> "La ${next.versionName} est prête : elle s'installe quand vous quittez l'appli, ou tout de suite (l'appli redémarre)."
            next != null -> "Nouvelle version disponible : ${next.versionName}."
            ui.checkedAt != null -> "À jour · vérifié ${Fmt.ago((System.currentTimeMillis() - ui.checkedAt!!) / 1000.0)}."
            else -> null
        }
        status?.let { Text(it, style = PxText.Body.copy(color = Px.White), modifier = Modifier.padding(top = 8.dp)) }
        ui.error?.let { Text(it, style = PxText.Body.copy(color = Px.Red), modifier = Modifier.padding(top = 6.dp)) }
        PermissionRow("Installer les mises à jour", "autorisation Android « applis inconnues » pour Que des watts", canInstall) {
            Perms.launch(context, updater.installPermissionIntent(), Perms.appDetailsIntent(context))
        }
        if (next != null && (ui.ready || ui.needsConfirmation) && !ui.waitingForRecording && !ui.installing) {
            PixelButton(
                "INSTALLER LA ${next.versionName}",
                { updater.installNow(context) },
                color = Px.Green,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 10.dp),
            )
        }
        PixelButton(
            if (ui.checking) "RECHERCHE…" else "VÉRIFIER MAINTENANT",
            updater::checkNow,
            enabled = !ui.checking && ui.downloaded == null,
            color = Px.Night2,
            textColor = Px.Light,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 10.dp),
        )
    }
}

/** Bandeau de l'accueil quand une nouvelle version attend (prête, ou accord nécessaire). */
@Composable
fun UpdateBanner(onOpenSettings: () -> Unit) {
    val context = LocalContext.current
    val updater = remember { (context.applicationContext as PixelRideApp).container.updater }
    val ui by updater.state.collectAsStateWithLifecycle()
    val next = ui.available ?: return
    if (!(ui.ready || ui.needsConfirmation) || ui.waitingForRecording || ui.installing) return
    Banner(
        text = "MISE À JOUR ${next.versionName} PRÊTE",
        color = Px.Green,
        action = {
            PixelButton(
                "INSTALLER",
                { if (updater.canInstall()) updater.installNow(context) else onOpenSettings() },
                color = Px.Green,
            )
        },
    )
}
