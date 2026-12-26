# Neo Backup

<!-- markdownlint-disable MD013 -->
<!-- cspell:ignore machiav3lli apksigner zipalign IzzyOnDroid -->

Release APK of [Neo Backup](https://github.com/NeoApplications/Neo-Backup) (`com.machiav3lli.backup`), an Android backup application for rooted devices licensed under AGPL-3.0, built from the sources of the upstream tag `8.4.0-1`.

The `android` target builds the `release` build type, shrunk and optimized by R8, with the JDK 21 and the Android SDK of the runner. The upstream Gradle wrapper runs from a temporary composite root that includes the clone, because the `gradle/gradle-daemon-jvm.properties` of the clone would make Gradle download a JetBrains JDK.

Gradle leaves the APK unsigned. `zipalign` and `apksigner` of the newest Android build-tools on the runner align it and sign it with the own key, using the default signature schemes of `apksigner` and no v4 signature. The R8 mapping and other build files are not published.

`ref: 8.4.0-1` with `patch: 0` and `patch_width: 3` releases `neo-backup-8_4_0-1-p000.apk` to this repository. Pull requests and manual builds upload `neo-backup-8_4_0-1-p000_dev_<run>_<attempt>.apk` to its `v999` draft.

The tests job first checks `scripts/build.sh` against stub tools, then runs the JVM unit tests of the `release` variant from `src/test` and fails when a test fails or none is executed. The instrumented tests of `src/androidTest` need a rooted device or emulator and are not run.

The signature differs from the ones of upstream, F-Droid and IzzyOnDroid, so Android installs the APK only after the installed Neo Backup is removed, and its data are lost.

Without patches `GRAVES_VERSION` does not reach the APK: its `versionName` stays the upstream `8.4.0-1` and its `versionCode` stays `8401`.

## List of patches

No patches: the APK is built from the unmodified upstream tag.
