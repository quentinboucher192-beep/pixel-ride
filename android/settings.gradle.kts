// Que des watts — application Android.
// Le module :core (Kotlin/JVM pur) se compile et se teste sans SDK Android.
// Le module :app n'est inclus que si un SDK Android est disponible
// (local.properties → sdk.dir, ou variables ANDROID_HOME / ANDROID_SDK_ROOT).

pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google\\.android.*")
                includeGroupByRegex("androidx.*")
                includeGroup("com.google.testing.platform")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google\\.android.*")
                includeGroupByRegex("androidx.*")
                includeGroup("com.google.testing.platform")
            }
        }
        mavenCentral()
    }
}

rootProject.name = "pixel-ride-android"

include(":core")

fun findAndroidSdk(): File? {
    val localProps = File(settingsDir, "local.properties")
    val fromLocalProps = if (localProps.isFile) {
        java.util.Properties().apply { localProps.inputStream().use { load(it) } }.getProperty("sdk.dir")
    } else {
        null
    }
    return listOfNotNull(
        fromLocalProps,
        providers.environmentVariable("ANDROID_HOME").orNull,
        providers.environmentVariable("ANDROID_SDK_ROOT").orNull,
    ).map { File(it) }.firstOrNull { it.isDirectory }
}

val androidSdk = findAndroidSdk()
if (androidSdk != null) {
    include(":app")
} else {
    logger.lifecycle("Que des watts : aucun SDK Android trouvé (sdk.dir, ANDROID_HOME, ANDROID_SDK_ROOT) — seul :core est inclus.")
}
