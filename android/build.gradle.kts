// Projet racine. Le plugin Android (AGP) n'est ajouté au classpath que si le module :app est
// inclus (SDK présent) : ainsi `./gradlew :core:test` fonctionne sans SDK ni accès au dépôt Google.
// AGP et le plugin Kotlin doivent partager le même chargeur de classes : ils sont donc tous deux
// déclarés ici, au niveau racine.
buildscript {
    if (findProject(":app") != null) {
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
        dependencies {
            classpath(libs.android.gradle.plugin)
        }
    }
}

plugins {
    alias(libs.plugins.kotlin.jvm) apply false
    alias(libs.plugins.kotlin.android) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.ksp) apply false
}
