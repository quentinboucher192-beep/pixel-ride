package fr.pixelride.app.util

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import fr.pixelride.core.garmin.GarminNames

/**
 * Détection de la montre Garmin : tout ce que le téléphone peut vérifier de la chaîne
 * « notification Que des watts → Garmin Connect → montre ».
 * Les réglages internes de Garmin Connect et de la montre ne sont pas lisibles depuis une autre appli.
 */
object GarminWatch {
    const val CONNECT_PACKAGE = "com.garmin.android.apps.connectmobile"

    data class Device(val name: String, val connected: Boolean)

    data class Report(
        val connectInstalled: Boolean,
        /** Garmin Connect a l'accès aux notifications (indispensable pour les relayer). */
        val connectReadsNotifications: Boolean,
        /** Garmin Connect n'est pas freiné par l'optimisation de la batterie. */
        val connectBatteryOk: Boolean,
        /** Permission « Appareils à proximité » (Android 12 et plus). */
        val bluetoothPermission: Boolean,
        /** null : pas de Bluetooth sur l'appareil. */
        val bluetoothOn: Boolean?,
        /** Montres et compteurs Garmin appairés avec le téléphone. */
        val devices: List<Device>,
    ) {
        val connectedDevice: Device? get() = devices.firstOrNull { it.connected }
    }

    fun hasBluetoothPermission(context: Context): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED

    fun detect(context: Context): Report {
        val installed = isInstalled(context)
        val listeners = NotificationManagerCompat.getEnabledListenerPackages(context)
        val pm = context.getSystemService(PowerManager::class.java)
        val batteryOk = !installed || pm == null || pm.isIgnoringBatteryOptimizations(CONNECT_PACKAGE)
        val permission = hasBluetoothPermission(context)
        val manager = context.getSystemService(BluetoothManager::class.java)
        val adapter = manager?.adapter
        val on = adapter?.isEnabled
        val devices = if (permission && adapter != null && on == true) bondedWatches(manager) else emptyList()
        return Report(
            connectInstalled = installed,
            connectReadsNotifications = installed && CONNECT_PACKAGE in listeners,
            connectBatteryOk = batteryOk,
            bluetoothPermission = permission,
            bluetoothOn = on,
            devices = devices,
        )
    }

    private fun isInstalled(context: Context): Boolean = try {
        context.packageManager.getPackageInfo(CONNECT_PACKAGE, 0)
        true
    } catch (e: PackageManager.NameNotFoundException) {
        false
    }

    /** Appareils Garmin appairés ; « connecté » si une liaison Bluetooth est ouverte en ce moment. */
    @SuppressLint("MissingPermission") // vérifiée par hasBluetoothPermission avant l'appel
    private fun bondedWatches(manager: BluetoothManager): List<Device> = try {
        val connected = runCatching { manager.getConnectedDevices(BluetoothProfile.GATT).map { it.address }.toSet() }.getOrDefault(emptySet())
        manager.adapter.bondedDevices.orEmpty()
            .filter { GarminNames.isGarminWatch(it.name) }
            .map { Device(it.name ?: "Garmin", it.address in connected || isConnected(it)) }
            .sortedByDescending { it.connected }
    } catch (e: SecurityException) {
        emptyList()
    }

    /** BluetoothDevice.isConnected() n'est pas publique : lue par réflexion, sans planter si elle manque. */
    private fun isConnected(device: BluetoothDevice): Boolean =
        runCatching { device.javaClass.getMethod("isConnected").invoke(device) as? Boolean }.getOrNull() == true

    // --- Réglages à ouvrir ---

    fun installIntent(): Intent = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$CONNECT_PACKAGE"))

    fun installWebIntent(): Intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=$CONNECT_PACKAGE"))

    fun openConnectIntent(context: Context): Intent? = context.packageManager.getLaunchIntentForPackage(CONNECT_PACKAGE)

    fun notificationAccessIntent(): Intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)

    fun connectDetailsIntent(): Intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$CONNECT_PACKAGE"))

    fun bluetoothSettingsIntent(): Intent = Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
}

/** Ouvre une adresse dans le navigateur (ou l'appli qui la gère, comme Strava). */
fun openUrl(context: Context, url: String): Boolean =
    Perms.launch(context, Intent(Intent.ACTION_VIEW, Uri.parse(url)))
