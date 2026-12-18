package fr.pixelride.app.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import fr.pixelride.app.ui.components.PixelPanel
import fr.pixelride.app.ui.components.PixelTopBar
import fr.pixelride.app.ui.theme.Px
import fr.pixelride.app.ui.theme.PxText
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val LICENSES_DIR = "licenses"

/** Affiche les licences embarquées (assets/licenses) : polices OFL et bibliothèques. */
@Composable
fun LicensesScreen(onBack: () -> Unit) {
    val context = LocalContext.current
    var files by remember { mutableStateOf<List<Pair<String, String>>?>(null) }
    LaunchedEffect(Unit) {
        files = withContext(Dispatchers.IO) {
            val assets = context.assets
            val names = assets.list(LICENSES_DIR).orEmpty().sorted().sortedBy { if (it.startsWith("NOTICE")) 0 else 1 }
            names.map { name ->
                name to runCatching { assets.open("$LICENSES_DIR/$name").bufferedReader().use { it.readText() } }
                    .getOrElse { "(lecture impossible)" }
            }
        }
    }
    Column(Modifier.fillMaxSize()) {
        PixelTopBar(title = "LICENCES", onBack = onBack)
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            val list = files
            if (list == null) {
                Text("Chargement…", style = PxText.Body)
            } else {
                list.forEach { (name, text) ->
                    PixelPanel(Modifier.fillMaxWidth()) {
                        Text(name.removeSuffix(".txt"), style = PxText.TitleS.copy(color = Px.Yellow))
                        Text(
                            text.trim(),
                            style = PxText.BodyS.copy(color = Px.Light),
                            modifier = Modifier.padding(top = 8.dp),
                        )
                    }
                }
            }
        }
    }
}
