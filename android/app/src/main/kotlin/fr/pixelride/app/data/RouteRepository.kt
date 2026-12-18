package fr.pixelride.app.data

import android.content.Context
import fr.pixelride.core.api.PixelRideApi
import fr.pixelride.core.api.RouteDetailCache
import fr.pixelride.core.api.RoutesCache
import fr.pixelride.core.model.RouteDetail
import fr.pixelride.core.model.RouteSummary
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Parcours du serveur, gardés en cache dans les fichiers de l'appli pour rester consultables
 * hors ligne (liste et détail : tracé, profil, checkpoints, segments).
 */
class RouteRepository(context: Context) {
    private val dir = File(context.applicationContext.filesDir, "routes").apply { mkdirs() }
    private val listFile = File(dir, "routes.json")

    private fun detailFile(id: String) = File(dir, "route_" + id.replace(Regex("[^A-Za-z0-9_-]"), "_") + ".json")

    suspend fun cachedList(): RoutesCache? = withContext(Dispatchers.IO) {
        if (listFile.isFile) RoutesCache.fromJson(listFile.readText()) else null
    }

    suspend fun cachedDetail(id: String): RouteDetailCache? = withContext(Dispatchers.IO) {
        val f = detailFile(id)
        if (f.isFile) RouteDetailCache.fromJson(f.readText()) else null
    }

    /** Télécharge la liste et la met en cache ; lève une ApiException en cas d'échec. */
    suspend fun refreshList(api: PixelRideApi): RoutesCache {
        val routes = api.routes()
        val cache = RoutesCache(System.currentTimeMillis(), routes)
        withContext(Dispatchers.IO) {
            writeAtomically(listFile, cache.toJson())
            // Supprime les détails des parcours qui n'existent plus.
            val keep = routes.map { detailFile(it.id).name }.toSet() + listFile.name
            dir.listFiles()?.filter { it.name !in keep }?.forEach { it.delete() }
        }
        return cache
    }

    /** Télécharge le détail d'un parcours et le met en cache. */
    suspend fun refreshDetail(api: PixelRideApi, id: String): RouteDetailCache {
        val detail: RouteDetail = api.route(id)
        val cache = RouteDetailCache(System.currentTimeMillis(), detail)
        withContext(Dispatchers.IO) { writeAtomically(detailFile(id), cache.toJson()) }
        return cache
    }

    /**
     * Précharge (pour le hors-ligne) le détail des parcours absents du cache ou modifiés depuis.
     * Les échecs sont ignorés : ce n'est qu'une mise en cache anticipée.
     */
    suspend fun prefetchDetails(api: PixelRideApi, routes: List<RouteSummary>) {
        for (r in routes) {
            val cached = cachedDetail(r.id)
            if (cached == null || cached.detail.route.updatedAt < r.updatedAt) {
                runCatching { refreshDetail(api, r.id) }
            }
        }
    }

    private fun writeAtomically(target: File, content: String) {
        val tmp = File(target.parentFile, target.name + ".tmp")
        tmp.writeText(content)
        if (!tmp.renameTo(target)) {
            target.delete()
            tmp.renameTo(target)
        }
    }
}
