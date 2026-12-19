package fr.pixelride.app.update

import android.annotation.SuppressLint
import android.app.Application
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.app.NotificationCompat
import fr.pixelride.app.AppContainer
import fr.pixelride.app.BuildConfig
import fr.pixelride.app.R
import fr.pixelride.app.notify.Notifier
import fr.pixelride.core.api.ApiException
import fr.pixelride.core.model.AppRelease
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withContext
import java.io.File
import java.security.MessageDigest

/** État de la mise à jour, affiché dans RÉGLAGES → MISE À JOUR et en bandeau sur l'accueil. */
data class UpdateUi(
    val checking: Boolean = false,
    /** Version plus récente que celle installée, connue du serveur. */
    val available: AppRelease? = null,
    /** Octets reçus pendant le téléchargement (null hors téléchargement). */
    val downloaded: Long? = null,
    /** APK téléchargée et vérifiée, prête à être installée. */
    val ready: Boolean = false,
    val installing: Boolean = false,
    /** Android demande une confirmation (première mise à jour, ou installation non silencieuse). */
    val needsConfirmation: Boolean = false,
    /** Installation repoussée : un enregistrement est en cours. */
    val waitingForRecording: Boolean = false,
    val error: String? = null,
    val checkedAt: Long? = null,
)

/**
 * Mise à jour automatique de l'appli : au démarrage (au plus toutes les 3 h), demande au serveur la
 * dernière version publiée, télécharge l'APK, vérifie sa taille, son SHA-256, son nom de paquet, son
 * numéro de version et sa signature (celle de l'appli installée), puis l'installe avec PackageInstaller :
 * en silence dès Android 12 une fois que l'appli s'est mise à jour elle-même, sinon après confirmation.
 * Jamais pendant un enregistrement (l'installation redémarre l'appli) ; si l'appli est à l'écran,
 * l'installation attend qu'on la quitte, ou le bouton INSTALLER.
 */
class AppUpdater(private val app: Application, private val container: AppContainer) {
    private val prefs = app.getSharedPreferences("app_update", Context.MODE_PRIVATE)
    private val mutable = MutableStateFlow(UpdateUi(checkedAt = prefs.getLong(KEY_CHECKED, 0).takeIf { it > 0 }))
    val state: StateFlow<UpdateUi> = mutable
    private val lock = Mutex()
    private val dir: File get() = File(app.noBackupFilesDir, "updates")
    private var readyFile: File? = null
    private var pendingConfirm: Intent? = null

    /** Vrai tant qu'une activité de l'appli est au premier plan (tenu par MainActivity). */
    @Volatile
    var foreground: Boolean = false

    val installedVersion: String get() = BuildConfig.VERSION_NAME.removeSuffix("-debug")

    /** L'utilisateur a autorisé l'appli à installer des applis (« sources inconnues »). */
    fun canInstall(): Boolean = app.packageManager.canRequestPackageInstalls()

    fun installPermissionIntent(): Intent =
        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + app.packageName))

    /** Appelé à chaque retour au premier plan : vérification (au plus toutes les 3 h). */
    fun onForeground() {
        foreground = true
        container.appScope.launch { check(force = false) }
    }

    /** L'appli quitte l'écran : bon moment pour installer une mise à jour prête. */
    fun onBackground() {
        foreground = false
        container.appScope.launch { installIfAllowed() }
    }

    /** Bouton VÉRIFIER : interroge le serveur tout de suite. */
    fun checkNow() {
        container.appScope.launch { check(force = true) }
    }

    /** Bouton INSTALLER : confirmation en attente, sinon installation immédiate (l'appli redémarre). */
    fun installNow(context: Context) {
        pendingConfirm?.let { confirm ->
            runCatching { context.startActivity(Intent(confirm).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                .onFailure { e -> mutable.update { it.copy(error = "Impossible d'ouvrir l'installation : ${e.message}") } }
            return
        }
        container.appScope.launch { installIfAllowed(userAsked = true) }
    }

    private suspend fun check(force: Boolean) {
        if (!lock.tryLock()) return
        try {
            val now = System.currentTimeMillis()
            if (mutable.value.ready && readyFile?.isFile == true) {
                installIfAllowedLocked(userAsked = false)
                return
            }
            if (!force && now - prefs.getLong(KEY_CHECKED, 0) < CHECK_EVERY_MS) return
            val api = container.api() ?: return
            mutable.update { it.copy(checking = true, error = null) }
            val latest = try {
                api.latestApp()
            } catch (e: ApiException) {
                mutable.update { it.copy(checking = false, error = if (force) "Vérification impossible : ${e.userMessage}" else null) }
                return
            }
            prefs.edit().putLong(KEY_CHECKED, now).apply()
            if (latest == null || latest.versionCode <= BuildConfig.VERSION_CODE) {
                withContext(Dispatchers.IO) { dir.deleteRecursively() }
                mutable.value = UpdateUi(checkedAt = now)
                return
            }
            mutable.update { it.copy(checking = false, available = latest, checkedAt = now, downloaded = 0) }
            val file = try {
                download(api, latest)
            } catch (e: ApiException) {
                mutable.update { it.copy(downloaded = null, error = "Téléchargement de la mise à jour impossible : ${e.userMessage}") }
                return
            } catch (e: UpdateRejected) {
                mutable.update { it.copy(downloaded = null, error = e.message) }
                return
            }
            readyFile = file
            mutable.update { it.copy(downloaded = null, ready = true, error = null) }
            installIfAllowedLocked(userAsked = false)
        } finally {
            mutable.update { it.copy(checking = false) }
            lock.unlock()
        }
    }

    /** Télécharge (ou reprend le fichier déjà vérifié) puis contrôle l'APK ; lève [UpdateRejected]. */
    private suspend fun download(api: fr.pixelride.core.api.PixelRideApi, release: AppRelease): File = withContext(Dispatchers.IO) {
        dir.mkdirs()
        dir.listFiles()?.filter { it.name != fileName(release) }?.forEach { it.delete() }
        val file = File(dir, fileName(release))
        if (!(file.isFile && file.length() == release.size && sha256(file) == release.sha256)) {
            val part = File(dir, fileName(release) + ".part")
            api.downloadApk(release.versionCode, part) { done -> mutable.update { it.copy(downloaded = done) } }
            if (part.length() != release.size || sha256(part) != release.sha256) {
                part.delete()
                throw UpdateRejected("Mise à jour refusée : fichier incomplet ou modifié en route.")
            }
            if (!part.renameTo(file)) throw UpdateRejected("Mise à jour : enregistrement du fichier impossible.")
        }
        val info = archiveInfo(file)
        val code = info?.let { if (Build.VERSION.SDK_INT >= 28) it.longVersionCode else @Suppress("DEPRECATION") it.versionCode.toLong() }
        when {
            info == null || info.packageName != app.packageName -> reject(file, "Mise à jour refusée : ce n'est pas l'appli Que des watts.")
            code != release.versionCode.toLong() -> reject(file, "Mise à jour refusée : numéro de version inattendu.")
            !sameSigner(info) -> reject(file, "Mise à jour refusée : signature différente de l'appli installée.")
        }
        file
    }

    private fun reject(file: File, message: String): Nothing {
        file.delete()
        throw UpdateRejected(message)
    }

    private suspend fun installIfAllowed(userAsked: Boolean = false) {
        if (!lock.tryLock()) return
        try {
            installIfAllowedLocked(userAsked)
        } finally {
            lock.unlock()
        }
    }

    private suspend fun installIfAllowedLocked(userAsked: Boolean) {
        val s = mutable.value
        val release = s.available ?: return
        val file = readyFile?.takeIf { s.ready && it.isFile } ?: return
        if (s.installing || s.needsConfirmation) return
        val recording = container.settings.current().activeRecording != null
        mutable.update { it.copy(waitingForRecording = recording) }
        // Pendant un enregistrement : jamais. Appli à l'écran : seulement sur demande (elle redémarre).
        if (recording || (foreground && !userAsked)) return
        try {
            withContext(Dispatchers.IO) { commit(release, file) }
            mutable.update { it.copy(installing = true, error = null) }
        } catch (e: Exception) {
            mutable.update { it.copy(error = "Installation impossible : ${e.message ?: e.javaClass.simpleName}") }
        }
    }

    private fun commit(release: AppRelease, file: File) {
        val installer = app.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(app.packageName)
            setSize(file.length())
            setInstallReason(PackageManager.INSTALL_REASON_USER)
            // Android 12+ : sans confirmation quand l'appli est son propre installateur (après la première fois).
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("base.apk", 0, file.length()).use { out ->
                file.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val intent = Intent(app, UpdateReceiver::class.java)
                .setAction(UpdateReceiver.ACTION_STATUS)
                .putExtra(UpdateReceiver.EXTRA_VERSION, release.versionName)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            session.commit(PendingIntent.getBroadcast(app, REQUEST_INSTALL, intent, flags).intentSender)
        }
    }

    /** Android demande une confirmation : à l'écran, on l'ouvre ; sinon, notification. */
    @SuppressLint("MissingPermission")
    internal fun onNeedsConfirmation(confirm: Intent, versionName: String) {
        pendingConfirm = confirm
        mutable.update { it.copy(installing = false, needsConfirmation = true) }
        if (foreground) {
            runCatching { app.startActivity(Intent(confirm).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            return
        }
        val notifier = container.notifier
        if (!notifier.canPost()) return
        val pi = PendingIntent.getActivity(app, REQUEST_CONFIRM, Intent(confirm).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val n = NotificationCompat.Builder(app, Notifier.CHANNEL_ALERTS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Mise à jour prête")
            .setContentText("Touchez pour installer Que des watts $versionName.")
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        app.getSystemService(android.app.NotificationManager::class.java).notify(Notifier.ID_UPDATE, n)
    }

    internal fun onInstallFailed(status: Int, message: String?) {
        pendingConfirm = null
        val text = when (status) {
            PackageInstaller.STATUS_FAILURE_ABORTED -> "Installation annulée : elle sera reproposée."
            PackageInstaller.STATUS_FAILURE_STORAGE -> "Installation impossible : espace de stockage insuffisant."
            PackageInstaller.STATUS_FAILURE_CONFLICT, PackageInstaller.STATUS_FAILURE_INCOMPATIBLE ->
                "Installation refusée par Android (signature ou version incompatible)."
            else -> "Installation échouée" + (message?.let { " : $it" } ?: ".")
        }
        mutable.update { it.copy(installing = false, needsConfirmation = false, error = text) }
    }

    /** Nouvelle version installée : fichiers de mise à jour supprimés. */
    internal fun onUpdated() {
        dir.deleteRecursively()
        readyFile = null
        pendingConfirm = null
        mutable.value = UpdateUi()
    }

    @Suppress("DEPRECATION")
    private fun archiveInfo(file: File): PackageInfo? {
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
        return app.packageManager.getPackageArchiveInfo(file.path, flags)
    }

    @Suppress("DEPRECATION")
    private fun sameSigner(archive: PackageInfo): Boolean {
        val pm = app.packageManager
        return if (Build.VERSION.SDK_INT >= 28) {
            val theirs = archive.signingInfo?.let { si -> if (si.hasMultipleSigners()) si.apkContentsSigners else si.signingCertificateHistory }
            val mine = pm.getPackageInfo(app.packageName, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo
                ?.let { si -> if (si.hasMultipleSigners()) si.apkContentsSigners else si.signingCertificateHistory }
            !theirs.isNullOrEmpty() && !mine.isNullOrEmpty() && theirs.map { it.toCharsString() }.toSet().containsAll(mine.map { it.toCharsString() })
        } else {
            val theirs = archive.signatures?.map { it.toCharsString() }?.toSet()
            val mine = pm.getPackageInfo(app.packageName, PackageManager.GET_SIGNATURES).signatures?.map { it.toCharsString() }?.toSet()
            !theirs.isNullOrEmpty() && theirs == mine
        }
    }

    private class UpdateRejected(message: String) : Exception(message)

    companion object {
        private const val KEY_CHECKED = "checkedAt"
        private const val CHECK_EVERY_MS = 3 * 60 * 60 * 1000L
        private const val REQUEST_INSTALL = 7001
        private const val REQUEST_CONFIRM = 7002

        private fun fileName(release: AppRelease) = "que-des-watts-${release.versionCode}.apk"

        fun sha256(file: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    md.update(buf, 0, n)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
