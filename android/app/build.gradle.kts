import java.util.Base64
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Application Android Que des watts (Compose). Ce module n'est inclus que si un SDK Android est présent.
plugins {
    // AGP est sur le classpath du projet racine (voir build.gradle.kts racine) : pas de version ici.
    id("com.android.application")
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
}

// --- Signature de la release : clé hors dépôt, lue dans l'environnement ---------------------------
// ANDROID_KEYSTORE_FILE (chemin) ou ANDROID_KEYSTORE_BASE64 (contenu encodé), ANDROID_KEYSTORE_PASSWORD,
// ANDROID_KEY_ALIAS, ANDROID_KEY_PASSWORD. Sans elles, la variante release est désactivée.
fun env(name: String): String? = providers.environmentVariable(name).orNull?.takeIf { it.isNotBlank() }

val releaseKeystore: File? = run {
    val path = env("ANDROID_KEYSTORE_FILE")
    val b64 = env("ANDROID_KEYSTORE_BASE64")
    when {
        path != null -> file(path).takeIf { it.isFile }
        b64 != null -> layout.buildDirectory.file("signing/release.jks").get().asFile.apply {
            parentFile.mkdirs()
            writeBytes(Base64.getMimeDecoder().decode(b64))
        }
        else -> null
    }
}
val canSignRelease = releaseKeystore != null &&
    env("ANDROID_KEYSTORE_PASSWORD") != null && env("ANDROID_KEY_ALIAS") != null && env("ANDROID_KEY_PASSWORD") != null

android {
    namespace = "fr.pixelride.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "fr.pixelride.app"
        minSdk = 26
        targetSdk = 36
        versionCode = env("PIXELRIDE_VERSION_CODE")?.toIntOrNull() ?: 1
        versionName = env("PIXELRIDE_VERSION_NAME") ?: "1.0.0"
    }

    signingConfigs {
        if (canSignRelease) {
            create("release") {
                storeFile = releaseKeystore
                storePassword = env("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = env("ANDROID_KEY_ALIAS")
                keyPassword = env("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            // Pas de minification : APK personnelle, on privilégie la robustesse (sérialisation, Room…).
            isMinifyEnabled = false
            if (canSignRelease) signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += setOf(
                "/META-INF/{AL2.0,LGPL2.1}",
                "/META-INF/versions/9/previous-compilation-data.bin",
                "/META-INF/versions/9/OSGI-INF/MANIFEST.MF",
            )
        }
    }
}

androidComponents {
    // « Sans les secrets de signature, seul le build debug est produit. »
    beforeVariants(selector().withBuildType("release")) { variant ->
        variant.enable = canSignRelease
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

ksp {
    arg("room.generateKotlin", "true")
}

dependencies {
    implementation(project(":core"))

    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.coroutines.play.services)

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.service)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.ui.tooling.preview)
    debugImplementation(libs.androidx.compose.ui.tooling)

    implementation(libs.androidx.room.runtime)
    implementation(libs.androidx.room.ktx)
    ksp(libs.androidx.room.compiler)

    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.play.services.location)
    implementation(libs.osmdroid.android)
    implementation(libs.androidx.media3.transformer)
    implementation(libs.androidx.media3.effect)
    implementation(libs.androidx.media3.common)
    implementation(libs.androidx.exifinterface)

    testImplementation(libs.junit)
}
