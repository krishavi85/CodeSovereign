'use strict';
/* The pinned download list for the Android toolchain (A2). Everything a download may fetch is written HERE, in code: the page, a model, a
 * project file or the environment cannot add an item, change a URL or change a checksum. Every archive is pinned by exact byte size and SHA-256;
 * a download that differs in either is deleted and never extracted. Redirects may only go to the hosts listed for that item.
 * Provenance (2026-11-14): the JDK checksum equals Adoptium's published `.sha256.txt`; the Gradle checksum equals Gradle's published value;
 * the command-line tools checksum was recorded from the A0 download over TLS from dl.google.com (cross-check it against the developer page
 * before widening the matrix). Windows x64 only for now. */
const MB = 1024 * 1024;

const ARCHIVES = Object.freeze({
  jdk: Object.freeze({
    id: 'jdk', label: 'Temurin JDK 17.0.21+9 (portable zip, no installer, no admin)',
    url: 'https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21%2B9/OpenJDK17U-jdk_x64_windows_hotspot_17.0.21_9.zip',
    host: 'github.com', redirectHosts: Object.freeze(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']),
    bytes: 191117380, sha256: '98518ecf554465057ee5509462631deeee374bc368c12a411d225cd29381f84b',
    top: 'jdk-17.0.21+9', marker: 'release', target: Object.freeze(['jdk-17'])
  }),
  'cmdline-tools': Object.freeze({
    id: 'cmdline-tools', label: 'Android SDK command-line tools 15859902 (sdkmanager)',
    url: 'https://dl.google.com/android/repository/commandlinetools-win-15859902_latest.zip',
    host: 'dl.google.com', redirectHosts: Object.freeze([]),
    bytes: 155655386, sha256: '90ae805d20434428bffcb699c290860f19bb5f66a67e6b330067e3de801fb04a',
    top: 'cmdline-tools', marker: 'lib/sdkmanager-classpath.jar', target: Object.freeze(['sdk', 'cmdline-tools', 'latest'])
  }),
  gradle: Object.freeze({
    id: 'gradle', label: 'Gradle 8.13 (binary distribution)',
    url: 'https://services.gradle.org/distributions/gradle-8.13-bin.zip',
    host: 'services.gradle.org', redirectHosts: Object.freeze(['services.gradle.org', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']),
    bytes: 136983045, sha256: '20f1b1176237254a6fc204d8434196fa11a4cfb387567519c61556e8710aed78',
    top: 'gradle-8.13', marker: 'lib/gradle-launcher-8.13.jar', target: Object.freeze(['gradle-8.13'])
  })
});

// SDK packages come from Google's repository through sdkmanager, which verifies each package against the checksum in Google's repository file.
// CodeSovereign cannot pin those in advance, and says so in the approval.
const SDK_PACKAGES = Object.freeze(['platform-tools', 'platforms;android-36', 'build-tools;35.0.0']);
// A4: what running the app in an emulator needs, installed by the same sdkmanager path, with its own approvals (the image is large)
const EMULATOR_PACKAGES = Object.freeze(['emulator', 'system-images;android-36;google_apis;x86_64']);
const EMULATOR_ESTIMATE_MB = 1500;                              // (est.) the emulator is a few hundred MB, the image 1 GB or more; sdkmanager shows the exact size when it runs
const SDK_HOST = 'dl.google.com';
const SDK_ESTIMATE_MB = 150;                                  // (est.) as measured in A0: three packages, a few hundred MB at most

const TERMS_URL = 'https://developer.android.com/studio/terms';
const ORDER = Object.freeze(['jdk', 'cmdline-tools', 'gradle']);
// the only folders under the toolchain root that a "remove" may touch (and the only ones an install creates)
const OWNED = Object.freeze(['jdk-17', 'sdk', 'gradle-8.13', 'gradle-home', 'android-user', 'avd', '_downloads', '_staging']);

function defaultManifest() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return null;   // the pinned archives are the Windows x64 builds
  return { archives: ARCHIVES, order: ORDER, packages: SDK_PACKAGES, sdkHost: SDK_HOST, termsUrl: TERMS_URL, owned: OWNED, estimateMb: SDK_ESTIMATE_MB, emulatorPackages: EMULATOR_PACKAGES, emulatorEstimateMb: EMULATOR_ESTIMATE_MB };
}

module.exports = { ARCHIVES, SDK_PACKAGES, EMULATOR_PACKAGES, SDK_HOST, TERMS_URL, ORDER, OWNED, MB, defaultManifest };
